import { isRecordLike } from '@sim/utils/object'
import { truncateAtCodePoint } from '@sim/utils/string'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { redactSensitiveValues } from '@/lib/core/security/redaction'
import { stripInteractiveCards } from '@/lib/mothership/chat/answer-text'
import { CREDENTIAL_SUBMISSION_PREFIX } from '@/lib/mothership/chat/credential-submission'
import { getAccessibleCopilotChatWithMessages } from '@/lib/mothership/chat/lifecycle'
import type { ToolCallStateResult } from '@/lib/mothership/request/types'

const MAX_HISTORY_CHARS = 64_000
const RECENT_TOOL_CHARS = 64_000
const MAX_RESULT_CHARS = 32_000

function compactObservation(content: string, limit: number): string {
  if (content.length <= limit) return content
  // CLI responses put identifiers first but often report counts, pagination and errors last.
  const tail = Math.floor(limit / 4)
  const start = content.length - tail
  const suffix = content.slice(start + Number((content.charCodeAt(start) & 0xfc00) === 0xdc00))
  return truncateAtCodePoint(content, limit - tail - 13, '\n[compacted]\n') + suffix
}

/** Put CLI receipts before bulk output so later compaction keeps the resource addresses. */
export function formatLocalResult({ success, output }: ToolCallStateResult): string {
  if (
    isRecordLike(output) &&
    typeof output.stdout === 'string' &&
    typeof output.exitCode === 'number'
  ) {
    const { stdout, observations, ...receipt } = output
    output = { ...receipt, stdout, observations }
  }
  return compactObservation(JSON.stringify({ success, output }), MAX_RESULT_CHARS)
}

/** Keep the prompt and tool/result pairs intact. Only shrink older observations in the
 * model's working copy, never the events Sim uses for replay, approval or persistence. */
export function compactLocalContext(messages: ChatCompletionMessageParam[]): void {
  let remaining = RECENT_TOOL_CHARS
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index]
    if (message.role === 'user') break
    if (message.role !== 'assistant' && message.role !== 'tool') continue
    if (typeof message.content === 'string') {
      const limit = Math.max(remaining, message.role === 'tool' ? 1024 : 512)
      if (message.content.length > limit) {
        message.content =
          message.role === 'tool'
            ? compactObservation(message.content, limit)
            : truncateAtCodePoint(message.content, limit - 12, '\n[compacted]')
      }
      remaining -= message.content.length
    }
    if (message.role !== 'assistant') continue
    for (const call of message.tool_calls ?? []) {
      if (call.type !== 'function') continue
      const args = call.function.arguments
      if (args.length > Math.max(remaining, 512)) {
        call.function.arguments = JSON.stringify({ compacted: truncateAtCodePoint(args, 220) })
      }
      remaining -= call.function.arguments.length
    }
  }
}

function replayText(role: 'user' | 'assistant', content: string): string {
  if (content.trimStart().startsWith(CREDENTIAL_SUBMISSION_PREFIX)) return ''
  const text = role === 'assistant' ? stripInteractiveCards(content) : content
  if (!text.trim() || /<\/?(?:credential|thinking|source|mothership-error)\b/i.test(text)) return ''
  return redactSensitiveValues(text)
}

/** Replays only plain transcript text through the already-admitted workspace Chat turn. */
export async function localHistory(input: {
  workspaceId: string
  userId: string
  chatId: string
  messageId: string
  message: string
}): Promise<ChatCompletionMessageParam[]> {
  const chat = await getAccessibleCopilotChatWithMessages(input.chatId, input.userId, {
    window: { kind: 'latest' },
  })
  if (
    !chat ||
    chat.userId !== input.userId ||
    chat.workspaceId !== input.workspaceId ||
    chat.organizationId !== null ||
    chat.workflowId !== null ||
    chat.type !== 'mothership'
  ) {
    throw new OrchestrationError('not_found', 'Chat not found')
  }

  const current = chat.messages.at(-1)
  if (
    chat.conversationId !== input.messageId ||
    !isRecordLike(current) ||
    current.role !== 'user' ||
    current.id !== input.messageId ||
    current.streamId !== input.messageId ||
    current.content !== input.message ||
    current.origin != null
  ) {
    throw new OrchestrationError('conflict', 'Chat turn is no longer current')
  }

  const prompt =
    input.message.length <= MAX_HISTORY_CHARS ? replayText('user', input.message) : null
  if (prompt === null || prompt.length > MAX_HISTORY_CHARS) {
    throw new OrchestrationError(
      'payload_too_large',
      'Message exceeds the local Chat context limit'
    )
  }

  if (!prompt) throw new OrchestrationError('validation', 'Unsupported Chat message')
  const history: ChatCompletionMessageParam[] = [{ role: 'user', content: prompt }]
  let remaining = MAX_HISTORY_CHARS - prompt.length
  for (let index = chat.messages.length - 2; index >= 0 && remaining > 0; index--) {
    const row = chat.messages[index]
    if (!isRecordLike(row) || row.origin != null || row.id === input.messageId) continue
    const { role, content } = row
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') continue
    if (content.length > MAX_HISTORY_CHARS) continue
    const text = replayText(role, content)
    if (!text) continue
    // Reserve room for earlier instructions and corrections in the bounded transcript page.
    const limit = remaining - Math.min(index * 512, Math.floor(remaining / 2))
    if (limit < 64) break
    const excerpt = compactObservation(text, limit)
    history.push({ role, content: excerpt })
    remaining -= excerpt.length
  }
  return history.reverse()
}
