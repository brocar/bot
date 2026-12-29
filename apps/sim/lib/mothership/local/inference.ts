import type {
  ChatCompletionChunk,
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions'
import { localAgentModel } from '@/lib/core/config/env-flags'
import { isModelProviderHidden } from '@/lib/core/config/model-providers'
import { WORKER_STREAM_IDLE_TIMEOUT_MS } from '@/lib/mothership/constants'
import { isModelBlacklisted } from '@/providers/model-blacklist'
import { createOmniRouteClient } from '@/providers/omniroute/client'

const MAX_RESPONSE_CHARS = 256_000

interface LocalTurnRequest {
  workspaceId: string
  localModel?: string
  remainingCalls: number
  messages: ChatCompletionMessageParam[]
  tools: ChatCompletionTool[]
  effort?: 'low' | 'medium' | 'high' | 'xhigh'
  signal?: AbortSignal
  onText: (text: string) => Promise<void>
}

interface LocalToolCall {
  name: string
  arguments: string
}

function resolveLocalModel(model = localAgentModel): string {
  if (!model?.startsWith('omniroute/') || model === 'omniroute/') {
    throw new Error('Set SIM_LOCAL_AGENT_MODEL or an omniroute/ DEFAULT_MODEL for local inference')
  }
  if (isModelProviderHidden('omniroute') || isModelBlacklisted(model)) {
    throw new Error('The local inference model is disabled by deployment policy')
  }
  return model.slice('omniroute/'.length)
}

/** Streams one OmniRoute completion, leaving tool execution and follow-up turns to the caller. */
export async function inferLocalTurn({
  workspaceId,
  localModel,
  messages,
  tools,
  remainingCalls,
  effort,
  signal,
  onText,
}: LocalTurnRequest) {
  signal?.throwIfAborted()
  const gatewayId = resolveLocalModel(localModel)
  const client = await createOmniRouteClient(workspaceId, signal)
  const stream = await client.chat.completions.create(
    {
      model: gatewayId,
      messages,
      tools: tools.length ? tools : undefined,
      reasoning_effort: effort,
      stream: true,
      stream_options: { include_usage: true },
    },
    { signal }
  )

  let text = ''
  let inputTokens = 0
  let outputTokens = 0
  let finishReason: ChatCompletionChunk.Choice['finish_reason'] = null
  const calls = new Map<number, LocalToolCall>()
  let chars = 0
  const watchdog = setTimeout(() => stream.controller.abort(), WORKER_STREAM_IDLE_TIMEOUT_MS)
  try {
    for await (const chunk of stream) {
      watchdog.refresh()
      signal?.throwIfAborted()
      if (chunk.usage) {
        inputTokens = chunk.usage.prompt_tokens ?? 0
        outputTokens = chunk.usage.completion_tokens ?? 0
      }
      const choice = chunk.choices[0]
      if (!choice) continue
      finishReason = choice.finish_reason ?? finishReason
      const content = choice.delta?.content || choice.delta?.refusal
      chars += content?.length ?? 0
      if (chars > MAX_RESPONSE_CHARS) throw new Error('Local Chat response exceeded its size limit')
      if (content) {
        text += content
        await onText(content)
      }
      for (const delta of choice.delta?.tool_calls ?? []) {
        const index = delta.index ?? 0
        chars += (delta.function?.name?.length ?? 0) + (delta.function?.arguments?.length ?? 0)
        if (chars > MAX_RESPONSE_CHARS || (!calls.has(index) && calls.size >= remainingCalls))
          throw new Error('Local Chat tool calls exceeded their size limit')
        const call = calls.get(index) ?? { name: '', arguments: '' }
        call.name += delta.function?.name ?? ''
        call.arguments += delta.function?.arguments ?? ''
        calls.set(index, call)
      }
    }
  } finally {
    clearTimeout(watchdog)
  }
  // The SDK may end iteration normally when the caller aborts the response body.
  signal?.throwIfAborted()
  if (stream.controller.signal.aborted && !finishReason)
    throw new Error('Local Chat inference was interrupted')
  if (finishReason !== 'stop' && finishReason !== 'tool_calls') {
    throw new Error(`OmniRoute did not complete the turn: ${finishReason ?? 'stream ended early'}`)
  }
  if (finishReason === 'tool_calls' && !calls.size) {
    throw new Error('OmniRoute did not return the requested tool calls')
  }
  const toolCalls = [...calls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, call]) => {
      if (!call.name) throw new Error('OmniRoute returned a tool call without a function name')
      return call
    })
  return { text, toolCalls, inputTokens, outputTokens, model: `omniroute/${gatewayId}` }
}
