import { AgentCliRawResult } from '@/lib/mothership/generated/agent-cli'
import type { StreamEvent, StreamingContext } from '@/lib/mothership/request/types'
import { scopeProviderToolCallId } from '@/lib/mothership/request/worker/tool-call-identity'

/** The worker normally publishes CLI effects. Sim's executor already publishes other tools' resources. */
export function localResourceEvents(
  results: readonly { callId: string; success: boolean; data: unknown }[],
  context: StreamingContext
): StreamEvent[] {
  const published = new Set<string>()
  const events: StreamEvent[] = []
  for (const result of results) {
    if (!result.success) continue
    const callId = context.providerToolCallIdentity
      ? scopeProviderToolCallId(result.callId, context.providerToolCallIdentity)
      : result.callId
    const call = context.toolCalls.get(callId)
    if (call?.execName !== 'sim_cli' || call.status !== 'success') continue
    const output = AgentCliRawResult.safeParse(result.data)
    if (!output.success || !output.data.resources) continue
    for (const [index, change] of output.data.resources.entries()) {
      if (change.op === 'upsert' && change.readOnly) continue
      const effectId = `${callId}:${index}`
      if (published.has(effectId)) continue
      published.add(effectId)
      events.push({ type: 'resource', payload: { ...change, effectId } })
    }
  }
  return events
}
