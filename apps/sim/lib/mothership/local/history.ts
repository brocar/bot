import { isRecordLike } from '@sim/utils/object'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { redactSensitiveValues } from '@/lib/core/security/redaction'
import { stripInteractiveCards } from '@/lib/mothership/chat/answer-text'
import { CREDENTIAL_SUBMISSION_PREFIX } from '@/lib/mothership/chat/credential-submission'
import { getAccessibleCopilotChatWithMessages } from '@/lib/mothership/chat/lifecycle'

const MAX_HISTORY_CHARS = 32_000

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
    if (content.length > remaining) break
    const text = replayText(role, content)
    if (!text) continue
    if (text.length > remaining) break
    history.push({ role, content: text })
    remaining -= text.length
  }
  return history.reverse()
}
