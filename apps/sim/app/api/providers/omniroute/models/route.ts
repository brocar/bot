import { listOmniRouteModelsContract } from '@/lib/api/contracts/providers'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { listOmniRouteModels } from '@/lib/provider-models/application/list-models'

export const GET = defineInternalJsonRoute({
  contract: listOmniRouteModelsContract,
  operation: listOmniRouteModels.operation,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'provider-models:omniroute:list' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: listOmniRouteModels,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
