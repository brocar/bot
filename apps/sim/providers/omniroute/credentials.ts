import type { ProviderRequest } from '@/providers/types'

const resolvedEndpoints = new WeakMap<ProviderRequest, { baseUrl: string; apiKey: string }>()

/** Only the dispatcher can bind a resolved pair. A caller-supplied `isBYOK` is not authority. */
export function bindOmniRouteEndpoint(request: ProviderRequest): void {
  if (request.byokBaseUrl && request.apiKey) {
    resolvedEndpoints.set(request, { baseUrl: request.byokBaseUrl, apiKey: request.apiKey })
  }
}

/** Reject request overrides at both dispatch and direct provider execution. */
export function assertOmniRouteCredentials(request: ProviderRequest): void {
  if (typeof window !== 'undefined')
    throw new Error('OmniRoute requests must execute on the server')
  const stored = resolvedEndpoints.get(request)
  if (
    request.azureEndpoint ||
    (stored
      ? request.byokBaseUrl !== stored.baseUrl || request.apiKey !== stored.apiKey
      : request.byokBaseUrl || request.apiKey)
  ) {
    throw new Error('OmniRoute does not accept request endpoint or API key overrides')
  }
}
