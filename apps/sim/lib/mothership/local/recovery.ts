import { generateId } from '@sim/utils/id'
import { truncateAtCodePoint } from '@sim/utils/string'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { isTerminalAsyncStatus } from '@/lib/mothership/async-runs/lifecycle'
import { getAsyncToolCalls } from '@/lib/mothership/async-runs/repository'
import { LoadSkill, RunCode, RunFunction } from '@/lib/mothership/generated/tool-catalog-v1'
import type { ToolCallStreamEvent } from '@/lib/mothership/request/session/contract'
import { setTerminalToolCallState } from '@/lib/mothership/request/tool-call-state'
import type { StreamEvent, StreamingContext } from '@/lib/mothership/request/types'

/** Rebuild model observations only. Never hand a replayed checkpoint back to tool dispatch. */
export async function recoverLocalTurn(
  events: readonly StreamEvent[],
  context: StreamingContext,
  messages: ChatCompletionMessageParam[]
): Promise<number> {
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
  let text = ''
  for (const event of events) {
    if (event.type === 'text') text += event.payload.text
    if (event.type === 'tool' && 'phase' in event.payload && event.payload.phase === 'call') {
      const call = event.payload
      const id = call.toolCallId
      // Approval updates re-emit the original call without its executable identity.
      if (calls.has(id) && call.status === 'executing') continue
      if (!id || calls.has(id) || calls.size >= 64) throw new Error('Invalid local Chat replay')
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
      const checkpoint = event.payload
      if (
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

  if (!calls.size) {
    if (events.some((event) => event.type !== 'session'))
      throw new Error('Invalid local Chat replay')
    return 0
  }

  // The committed model view can precede the result frame and differs from UI-only output.
  const receipts = new Map((await getAsyncToolCalls(asyncIds)).map((row) => [row.toolCallId, row]))
  for (const [id, { call, text }] of calls) {
    const tool = context.toolCalls.get(id)
    if (!tool || tool.name !== call.toolName) throw new Error('Incomplete local Chat replay')
    const name = call.execName ?? call.toolName
    if (call.executor === 'sim') {
      const row = receipts.get(id)
      if (
        !row ||
        row.runId !== context.runId ||
        row.toolName !== call.toolName ||
        row.executableName !== name ||
        (name !== 'sim_cli' && name !== RunCode.id && name !== RunFunction.id) ||
        row.executionRevokedAt ||
        !isTerminalAsyncStatus(row.status) ||
        row.status === 'cancelled' ||
        row.result == null ||
        (tool.result && tool.result.success !== (row.status === 'completed'))
      ) {
        throw new Error('Local Chat tool outcome is unconfirmed. Verify actions before retrying.')
      }
      setTerminalToolCallState(tool, {
        status: row.status === 'completed' ? 'success' : 'error',
        output: row.result,
        error: row.error ?? undefined,
      })
    }
    if (!tool.result) throw new Error('Incomplete local Chat tool result')
    const callId = generateId()
    messages.push(
      {
        role: 'assistant',
        content: text || null,
        tool_calls: [
          {
            id: callId,
            type: 'function',
            function: { name, arguments: JSON.stringify(call.arguments ?? {}) },
          },
        ],
      },
      {
        role: 'tool',
        tool_call_id: callId,
        content: truncateAtCodePoint(JSON.stringify(tool.result), 32_000, '\n[truncated]'),
      }
    )
  }
  return calls.size
}
