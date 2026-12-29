import { workerHeartbeatContract } from '@/lib/api/contracts/workers'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { heartbeatWorker } from '@/lib/workers/application/presence'
import { workerDeviceAuth, workerDeviceRateLimit } from '@/lib/workers/route-auth'
import { workerFeatureAuth } from '@/lib/workers/route-gate'

export const POST = defineInternalJsonRoute({
  contract: workerHeartbeatContract,
  operation: heartbeatWorker.operation,
  useCase: heartbeatWorker,
  auth: workerFeatureAuth(workerDeviceAuth),
  rateLimit: workerDeviceRateLimit('workers.heartbeat', 10, 6),
  parseOptions: { maxBodyBytes: 4096 },
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ body }) => body,
})
