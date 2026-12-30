import { isDeepStrictEqual } from 'node:util'
import { generateId } from '@sim/utils/id'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { resolveEmbeddedCliCommand } from 'sim/embed'
import { isTerminalAsyncStatus } from '@/lib/mothership/async-runs/lifecycle'
import { getAsyncToolCalls } from '@/lib/mothership/async-runs/repository'
import { PERMISSION_WAIT_TIMEOUT_MS } from '@/lib/mothership/constants'
import { AgentCliRawResult, AgentCliRequest } from '@/lib/mothership/generated/agent-cli'
import { LoadSkill, RunCode, RunFunction } from '@/lib/mothership/generated/tool-catalog-v1'
import { formatLocalResult } from '@/lib/mothership/local/history'
import { getToolCallUI, registerPendingToolPromise } from '@/lib/mothership/request/handlers/types'
import type { ToolCallStreamEvent } from '@/lib/mothership/request/session/contract'
import { setTerminalToolCallState } from '@/lib/mothership/request/tool-call-state'
import { executeToolAndReport } from '@/lib/mothership/request/tools/executor'
import { runGatedToolExecution, skipOutput } from '@/lib/mothership/request/tools/permission'
import type {
  ExecutionContext,
  OrchestratorOptions,
  StreamEvent,
  StreamingContext,
  ToolCallState,
} from '@/lib/mothership/request/types'
import { isToolHiddenInUi } from '@/lib/mothership/tools/client/hidden-tools'

function unconfirmed() {
  return new Error(
    'Local Chat tool outcome is unconfirmed. Verify what changed and confirm the remaining steps in a new message.'
  )
}

/** Fence canonical operations, not model-generated call IDs, CLI aliases or argument spelling. */
async function writeOperations(name: string, args?: Record<string, unknown>): Promise<string[]> {
  if (name === RunCode.id || name === RunFunction.id) return ['code']
  const request = AgentCliRequest.safeParse(args?.request)
  if (name !== 'sim_cli' || !request.success || request.data.invocation.kind !== 'cli')
    throw unconfirmed()
  const command = resolveEmbeddedCliCommand(request.data.invocation.argv)
  if (command === null) return []
  if (!command?.operations.length) throw unconfirmed()
  const { resolveOperation } = await import('@/lib/api/mcp/catalog')
  const writes: string[] = []
  for (const operation of command.operations) {
    if ('error' in (await resolveOperation(operation, 'read'))) writes.push(operation)
  }
  return writes
}

function confirmWrite(name: string, output: unknown) {
  if (name !== 'sim_cli') return
  const result = AgentCliRawResult.safeParse(output)
  if (!result.success || result.data.exitCode !== 0 || result.data.sinkError) throw unconfirmed()
}

/** Validate the entire replay before handing any outstanding approvals to the authorized loop. */
export async function recoverLocalTurn(
  events: readonly StreamEvent[],
  context: StreamingContext,
  messages: ChatCompletionMessageParam[]
) {
  const first = events[0]
  if (
    first?.type !== 'session' ||
    first.payload.kind !== 'chat' ||
    first.payload.chatId !== context.chatId ||
    !context.runId ||
    !context.executionId
  ) {
    throw new Error('Local Chat replay is unavailable. Check the conversation before retrying.')
  }

  const calls = new Map<string, { call: ToolCallStreamEvent['payload']; text: string }>()
  const pending = new Set<string>()
  const asyncIds: string[] = []
  let checkpoint: StreamingContext['awaitingAsyncContinuation']
  let text = ''
  for (const event of events) {
    if (event.type === 'text') text += event.payload.text
    if (event.type === 'tool' && 'phase' in event.payload && event.payload.phase === 'call') {
      const call = event.payload
      const id = call.toolCallId
      // Approval updates re-emit the original call without its executable identity.
      if (calls.has(id) && call.status === 'executing') continue
      if (!id || calls.has(id) || calls.size >= 64) throw new Error('Invalid local Chat replay')
      checkpoint = undefined
      if (call.executor === 'sim' && call.mode === 'async') {
        pending.add(id)
        asyncIds.push(id)
      } else if (call.executor !== 'go' || call.toolName !== LoadSkill.id || call.mode !== 'sync') {
        throw new Error('Unsupported local Chat replay tool')
      }
      calls.set(id, { call, text })
      text = ''
    }
    if (event.type === 'run' && event.payload.kind === 'checkpoint_pause') {
      checkpoint = event.payload
      if (
        !checkpoint.checkpointId ||
        checkpoint.runId !== context.runId ||
        checkpoint.executionId !== context.executionId ||
        !pending.size ||
        checkpoint.pendingToolCallIds.length !== pending.size ||
        !checkpoint.pendingToolCallIds.every((id) => pending.delete(id))
      ) {
        throw new Error('Invalid local Chat checkpoint')
      }
    }
  }
  if (pending.size)
    throw new Error(
      'Interrupted local Chat checkpoint. Verify changes and confirm the remaining steps in a new message.'
    )
  if (text) throw new Error('Local Chat cannot safely regenerate a partial response.')
  if (calls.size !== context.toolCalls.size || context.errors.length) {
    throw new Error('Incomplete local Chat replay')
  }
  if (!calls.size && events.some((event) => event.type !== 'session'))
    throw new Error('Invalid local Chat replay')

  // The committed model view can precede the result frame and differs from UI-only output.
  const receipts = new Map((await getAsyncToolCalls(asyncIds)).map((row) => [row.toolCallId, row]))
  const approvals: { tool: ToolCallState; expiresAt: number }[] = []
  let readOnly = false
  const writes = new Set<string>()
  for (const [id, { call }] of calls) {
    const tool = context.toolCalls.get(id)
    if (!tool || tool.name !== call.toolName) throw new Error('Incomplete local Chat replay')
    if (call.executor !== 'sim') {
      if (!tool.result) throw new Error('Incomplete local Chat tool result')
      continue
    }
    const name = call.execName ?? call.toolName
    const row = receipts.get(id)
    if (
      !row ||
      row.runId !== context.runId ||
      row.toolName !== call.toolName ||
      row.executableName !== name ||
      (name !== 'sim_cli' && name !== RunCode.id && name !== RunFunction.id) ||
      row.executionRevokedAt ||
      row.targetWorkspaceId ||
      tool.targetWorkspaceId ||
      row.assistantAction ||
      !isDeepStrictEqual(row.args, call.arguments) ||
      !isDeepStrictEqual(row.args, tool.params)
    )
      throw unconfirmed()
    tool.execName = name
    const operations = await writeOperations(name, call.arguments)
    for (const operation of operations) writes.add(operation)
    if (row.status === 'pending') {
      const ui = getToolCallUI(call)
      if (
        ui.hidden ||
        ui.internal ||
        ui.clientExecutable ||
        isToolHiddenInUi(call.toolName) ||
        !row.permissionRequestedAt ||
        call.status !== 'awaiting_approval' ||
        row.executionAttempts !== 0 ||
        row.executionStartedAt ||
        row.executionSettledAt ||
        row.claimedAt ||
        row.claimedBy ||
        row.executionOwnerToken ||
        (tool.result && !(row.permissionDecision === 'skip' && tool.status === 'skipped'))
      )
        throw unconfirmed()
      if (row.permissionDecision === 'skip') {
        readOnly = true
        setTerminalToolCallState(tool, { status: 'skipped', output: skipOutput(tool.name) })
        continue
      }
      if (!checkpoint?.pendingToolCallIds.includes(id)) throw unconfirmed()
      tool.deadlineAt = row.executionDeadlineAt?.getTime()
      approvals.push({
        tool,
        expiresAt: row.permissionRequestedAt.getTime() + PERMISSION_WAIT_TIMEOUT_MS,
      })
      continue
    }
    if (
      !isTerminalAsyncStatus(row.status) ||
      row.status === 'cancelled' ||
      row.permissionDecision === 'skip' ||
      row.result == null ||
      (tool.result && tool.status !== (row.status === 'completed' ? 'success' : 'error'))
    )
      throw unconfirmed()
    if (operations.length) {
      if (row.status !== 'completed' || row.error) throw unconfirmed()
      confirmWrite(name, row.result)
    }
    setTerminalToolCallState(tool, {
      status: row.status === 'completed' ? 'success' : 'error',
      output: row.result,
      error: row.error ?? undefined,
    })
  }

  function appendObservations() {
    for (const { tool } of approvals) {
      if (tool.status === 'skipped') readOnly = true
      else {
        if (tool.status !== 'success' || !tool.result?.success) throw unconfirmed()
        confirmWrite(tool.execName ?? tool.name, tool.result.output)
      }
    }
    for (const [id, { call, text }] of calls) {
      const tool = context.toolCalls.get(id)
      if (!tool?.result) throw new Error('Incomplete local Chat tool result')
      const name = call.execName ?? call.toolName
      const args = name === 'sim_cli' ? { args: call.arguments?.args } : call.arguments
      const callId = generateId()
      messages.push(
        {
          role: 'assistant',
          content: text || null,
          tool_calls: [
            {
              id: callId,
              type: 'function',
              function: {
                name,
                arguments: JSON.stringify(args ?? {}),
              },
            },
          ],
        },
        { role: 'tool', tool_call_id: callId, content: formatLocalResult(tool.result) }
      )
    }
  }

  const outstanding = new Map<string, string>()
  async function checkDispatch(name: string, args: Record<string, unknown>, id: string) {
    if (!calls.size) return
    const operations = await writeOperations(name, args)
    if (!operations.length) return
    if (readOnly) return 'A tool was declined. Only reads are available. No action was taken.'
    if (operations.some((operation) => writes.has(operation))) {
      return 'This operation already completed or is in progress. No action was taken. Do not retry it. Ask the user to confirm any additional work of this kind in a new message.'
    }
    // Reserve before dispatch so sibling calls in the same model response cannot race.
    for (const operation of operations) writes.add(operation)
    outstanding.set(id, name)
  }

  function settle(id: string, success: boolean, output: unknown) {
    const name = outstanding.get(id)
    if (!name) return
    outstanding.delete(id)
    if (!success || output == null) throw unconfirmed()
    confirmWrite(name, output)
  }

  if (!approvals.length || !checkpoint) {
    appendObservations()
    return { count: calls.size, checkDispatch, settle, readOnly }
  }
  const approvalCheckpoint = {
    ...checkpoint,
    pendingToolCallIds: approvals.map(({ tool }) => tool.id),
  }
  return {
    count: calls.size,
    checkDispatch,
    settle,
    get readOnly() {
      return readOnly
    },
    approvalCheckpoint,
    appendObservations,
    async reconnect(execution: ExecutionContext, options: OrchestratorOptions) {
      if (
        execution.requestMode !== 'agent' ||
        !options.interactive ||
        options.autoExecuteTools === false
      )
        throw unconfirmed()
      await options.assertControllerOwnership?.()
      options.abortSignal?.throwIfAborted()
      context.awaitingAsyncContinuation = approvalCheckpoint
      for (const { tool, expiresAt } of approvals) {
        registerPendingToolPromise(
          context,
          tool.id,
          runGatedToolExecution(
            tool,
            tool.id,
            tool.name,
            tool.params,
            'sim',
            context,
            options,
            async () => {
              await options.assertControllerOwnership?.()
              options.abortSignal?.throwIfAborted()
              return executeToolAndReport(tool.id, context, execution, options)
            },
            true,
            expiresAt
          )
        )
      }
    },
  }
}
