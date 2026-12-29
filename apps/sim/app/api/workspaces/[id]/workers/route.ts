import { listWorkersContract } from '@/lib/api/contracts/workers'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { listWorkspaceWorkers } from '@/lib/workers/application/presence'
import { workerFeatureAuth } from '@/lib/workers/route-gate'

export const GET = defineInternalJsonRoute({
  contract: listWorkersContract,
  operation: listWorkspaceWorkers.operation,
  useCase: listWorkspaceWorkers,
  auth: workerFeatureAuth(internalSessionAuth),
  rateLimit: internalRateLimits.user({
    bucketName: 'workers.list',
    config: { maxTokens: 60, refillRate: 60, refillIntervalMs: 60_000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params, query }) => ({ workspaceId: params.id, ...query }),
})
