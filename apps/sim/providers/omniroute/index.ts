import type { StreamingExecution } from '@/executor/types'
import { getProviderDefaultModel, getProviderModels } from '@/providers/models'
import { OMNIROUTE_CLIENT_CONFIG } from '@/providers/omniroute/client'
import { assertOmniRouteCredentials } from '@/providers/omniroute/credentials'
import { listOmniRouteDeploymentModels } from '@/providers/omniroute/deployment'
import {
  executeSelfHostedChatRequest,
  type SelfHostedProviderConfig,
} from '@/providers/openai-compat/self-hosted'
import type { ProviderConfig, ProviderRequest, ProviderResponse } from '@/providers/types'
import { useProvidersStore } from '@/stores/providers'

const OMNIROUTE_CONFIG: SelfHostedProviderConfig = {
  ...OMNIROUTE_CLIENT_CONFIG,
  maxTokensField: 'max_completion_tokens',
  forwardReasoningEffort: true,
  responseFormat: 'strict-deferred',
  reasoningFields: ['reasoning_content'],
  nameToolMessages: true,
}

/** OmniRoute gateway, independent of LiteLLM. */
export const omnirouteProvider: ProviderConfig = {
  id: 'omniroute',
  name: 'OmniRoute',
  description: 'OmniRoute gateway with an OpenAI-compatible API',
  version: '1.0.0',
  models: getProviderModels('omniroute'),
  defaultModel: getProviderDefaultModel('omniroute'),

  async initialize() {
    if (typeof window !== 'undefined') return
    try {
      this.models = await listOmniRouteDeploymentModels()
    } catch {
      OMNIROUTE_CONFIG.logger.warn('OmniRoute model discovery failed')
      this.models = []
    }
    useProvidersStore.getState().setProviderModels('omniroute', this.models)
  },

  async executeRequest(request: ProviderRequest): Promise<ProviderResponse | StreamingExecution> {
    assertOmniRouteCredentials(request)
    return executeSelfHostedChatRequest(request, OMNIROUTE_CONFIG)
  },
}
