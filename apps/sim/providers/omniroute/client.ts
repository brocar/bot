import { createLogger } from '@sim/logger'
import type OpenAI from 'openai'
import { getApiKeyWithBYOK } from '@/lib/api-key/byok'
import { getOmniRouteDeployment } from '@/providers/omniroute/deployment'
import {
  createSelfHostedClient,
  type SelfHostedClientConfig,
} from '@/providers/openai-compat/self-hosted-client'

/** Deployment credentials are read only when there is no stored endpoint. */
export const OMNIROUTE_CLIENT_CONFIG: SelfHostedClientConfig = {
  providerId: 'omniroute',
  providerName: 'OmniRoute',
  logger: createLogger('OmniRouteProvider'),
  getBaseUrl: () => getOmniRouteDeployment().baseUrl,
  getApiKey: () => getOmniRouteDeployment().apiKey,
  allowRequestEndpoint: false,
}

/** Resolves the workspace's gateway for server-side inference outside the workflow executor. */
export async function createOmniRouteClient(
  workspaceId: string,
  signal?: AbortSignal
): Promise<OpenAI> {
  if (typeof window !== 'undefined')
    throw new Error('OmniRoute requests must execute on the server')
  const { apiKey, baseUrl } = await getApiKeyWithBYOK(
    'omniroute',
    '',
    workspaceId,
    undefined,
    signal
  )
  return createSelfHostedClient(
    { apiKey, byokBaseUrl: baseUrl ?? undefined, abortSignal: signal },
    OMNIROUTE_CLIENT_CONFIG
  )
}
