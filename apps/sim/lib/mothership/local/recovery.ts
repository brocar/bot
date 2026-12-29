import { isDeepStrictEqual } from 'node:util'
import { generateId } from '@sim/utils/id'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { resolveEmbeddedCliCommand } from 'sim/embed'
import { isTerminalAsyncStatus } from '@/lib/mothership/async-runs/lifecycle'
import { getAsyncToolCalls } from '@/lib/mothership/async-runs/repository'
import { PERMISSION_WAIT_TIMEOUT_MS } from '@/lib/mothership/constants'
import { AgentCliRequest } from '@/lib/mothership/generated/agent-cli'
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

/** Only commands whose entire operation set is classified as read-only can follow a recovered write. */
export async function isLocalRead(name: string, args?: Record<string, unknown>): Promise<boolean> {
  if (name === LoadSkill.id) return true
  if (name !== 'sim_cli') return false
  const request = AgentCliRequest.safeParse(args?.request)
  if (!request.success || request.data.invocation.kind !== 'cli') return false
  const command = resolveEmbeddedCliCommand(request.data.invocation.argv)
  if (command === null) return true
  if (!command?.operations.length) return false
  const { resolveOperation } = await import('@/lib/api/mcp/catalog')
  for (const operation of command.operations) {
    if ('error' in (await resolveOperation(operation, 'read'))) return false
  }
  return true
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
    throw new Error('Interrupted local Chat checkpoint. Verify actions before retrying.')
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
  const unconfirmed = () =>
    new Error('Local Chat tool outcome is unconfirmed. Verify actions before retrying.')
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
      readOnly = true
      if (row.permissionDecision === 'skip') {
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
    readOnly ||= !(await isLocalRead(name, call.arguments))
    setTerminalToolCallState(tool, {
      status: row.status === 'completed' ? 'success' : 'error',
      output: row.result,
      error: row.error ?? undefined,
    })
  }

  function appendObservations() {
    for (const [id, { call, text }] of calls) {
      const tool = context.toolCalls.get(id)
      if (!tool?.result) throw new Error('Incomplete local Chat tool result')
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
                name: call.execName ?? call.toolName,
                arguments: JSON.stringify(call.arguments ?? {}),
              },
            },
          ],
        },
        { role: 'tool', tool_call_id: callId, content: formatLocalResult(tool.result) }
      )
    }
  }
  if (!approvals.length || !checkpoint) {
    appendObservations()
    return { count: calls.size, readOnly }
  }
  const approvalCheckpoint = {
    ...checkpoint,
    pendingToolCallIds: approvals.map(({ tool }) => tool.id),
  }
  return {
    count: calls.size,
    readOnly,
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
