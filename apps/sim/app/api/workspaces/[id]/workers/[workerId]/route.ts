import { revokeWorkerDeviceContract } from '@/lib/api/contracts/workers'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { revokeWorkerDevice } from '@/lib/workers/application/devices'
import { workerFeatureAuth } from '@/lib/workers/route-gate'

export const DELETE = defineInternalJsonRoute({
  contract: revokeWorkerDeviceContract,
  operation: revokeWorkerDevice.operation,
  useCase: revokeWorkerDevice,
  auth: workerFeatureAuth(internalSessionAuth),
  rateLimit: internalRateLimits.user({
    bucketName: 'workers.revoke',
    config: { maxTokens: 60, refillRate: 60, refillIntervalMs: 60_000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params }) => ({ workspaceId: params.id, workerId: params.workerId }),
})
