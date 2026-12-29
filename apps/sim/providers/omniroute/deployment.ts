import { openAICompatibleModelListSchema } from '@/lib/api/contracts/providers'
import { env } from '@/lib/core/config/env'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { getOpenAICompatibleApiBaseUrl } from '@/providers/openai-compat/base-url'

/** Checks the operator endpoint before using the deployment credential. */
export function getOmniRouteDeployment() {
  if (typeof window !== 'undefined')
    throw new Error('OmniRoute requests must execute on the server')
  const baseUrl = env.OMNIROUTE_BASE_URL?.trim()
  if (!baseUrl) throw new Error('OMNIROUTE_BASE_URL is required for OmniRoute provider')
  try {
    const endpoint = new URL(baseUrl)
    if (
      !['http:', 'https:'].includes(endpoint.protocol) ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error('Unsupported endpoint')
    }
  } catch (cause) {
    throw new Error('Invalid OmniRoute deployment endpoint', { cause })
  }
  const apiKey = env.OMNIROUTE_API_KEY?.trim()
  if (!apiKey) throw new Error('OMNIROUTE_API_KEY is required for OmniRoute provider')
  return { baseUrl, apiKey }
}

/** Lists the configured gateway only; a missing endpoint disables discovery. */
export async function listOmniRouteDeploymentModels(): Promise<string[]> {
  if (!env.OMNIROUTE_BASE_URL?.trim()) return []
  const { baseUrl, apiKey } = getOmniRouteDeployment()
  const apiBaseUrl = getOpenAICompatibleApiBaseUrl(baseUrl)
  // egress-direct: the operator's own model server named by the deployment
  const response = await fetch(`${apiBaseUrl}/models`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  })
  if (!response.ok) {
    await response.body?.cancel().catch(() => {})
    throw new Error('OmniRoute rejected model discovery')
  }
  const payload = await readResponseJsonWithLimit(response, {
    maxBytes: 5 * 1024 * 1024,
    label: 'OmniRoute model list',
  })
  const data = openAICompatibleModelListSchema.parse(payload)
  if (data.data.length > 10_000) throw new Error('OmniRoute catalog exceeds 10000 entries')
  return data.data.map((model) => `omniroute/${model.id}`)
}
