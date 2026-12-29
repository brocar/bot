import { workerIdentityContract } from '@/lib/api/contracts/workers'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { getWorkerIdentity } from '@/lib/workers/application/devices'
import { workerDeviceAuth, workerDeviceRateLimit } from '@/lib/workers/route-auth'
import { workerFeatureAuth } from '@/lib/workers/route-gate'

export const GET = defineInternalJsonRoute({
  contract: workerIdentityContract,
  operation: getWorkerIdentity.operation,
  useCase: getWorkerIdentity,
  auth: workerFeatureAuth(workerDeviceAuth),
  rateLimit: workerDeviceRateLimit('workers.identity', 60),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: () => ({}),
})
