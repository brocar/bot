import type { Logger } from '@sim/logger'
import OpenAI from 'openai'
import { createPinnedFetch, validateUrlWithDNS } from '@/lib/core/security/input-validation.server'
import { getCachedProviderClient } from '@/providers/client-cache'
import { getOpenAICompatibleApiBaseUrl } from '@/providers/openai-compat/base-url'
import { openAICompatTransport } from '@/providers/transport'
import type { ProviderRequest } from '@/providers/types'

/** Connection settings shared by workflow execution and standalone clients. */
export interface SelfHostedClientConfig {
  providerId: 'vllm' | 'litellm' | 'omniroute'
  providerName: string
  logger: Logger
  getBaseUrl: () => string | undefined
  getApiKey: () => string | undefined
  /** Only providers that support caller-supplied servers honor `request.azureEndpoint`. */
  allowRequestEndpoint: boolean
}

/** Builds a client for the deployment or pins a saved or user-supplied endpoint to its validated IP. */
export async function createSelfHostedClient(
  request: Pick<ProviderRequest, 'apiKey' | 'byokBaseUrl' | 'azureEndpoint' | 'abortSignal'>,
  config: SelfHostedClientConfig
): Promise<OpenAI> {
  const { providerId, providerName, logger } = config
  const storedEndpoint = request.byokBaseUrl?.trim() || undefined
  const untrustedEndpoint =
    storedEndpoint || (config.allowRequestEndpoint ? request.azureEndpoint : undefined)

  const baseUrl = (untrustedEndpoint || config.getBaseUrl())?.trim()
  if (!baseUrl) {
    throw new Error(`${providerId.toUpperCase()}_BASE_URL is required for ${providerName} provider`)
  }
  const apiBaseUrl = getOpenAICompatibleApiBaseUrl(baseUrl)

  /** The operator can allowlist a private server, but every untrusted URL must pass the profile. */
  let pinnedFetch: typeof fetch | undefined
  let pinnedIP: string | undefined
  if (untrustedEndpoint) {
    const validation = await validateUrlWithDNS(
      untrustedEndpoint,
      `${providerName} endpoint`,
      'selfHostedService'
    )
    if (!validation.isValid) {
      logger.warn('Blocked SSRF attempt via an untrusted endpoint', {
        endpoint: untrustedEndpoint,
        stored: Boolean(storedEndpoint),
        error: validation.error,
      })
      throw new Error(`Invalid ${providerName} endpoint: ${validation.error}`)
    }
    pinnedIP = validation.resolvedIP
    pinnedFetch = createPinnedFetch(pinnedIP, { profile: 'selfHostedService' })
  }

  /** The deployment's own key goes only to its own base URL, never to an untrusted endpoint. */
  const apiKey = request.apiKey || (untrustedEndpoint ? undefined : config.getApiKey()) || 'empty'
  return getCachedProviderClient(
    `${providerId}::${apiKey}::${apiBaseUrl}::${pinnedIP ?? 'no-pin'}`,
    () =>
      new OpenAI({
        ...openAICompatTransport(),
        apiKey,
        baseURL: apiBaseUrl,
        ...(pinnedFetch ? { fetch: pinnedFetch } : {}),
        ...(providerId === 'omniroute' ? { fetchOptions: { redirect: 'error' as const } } : {}),
      })
  )
}
