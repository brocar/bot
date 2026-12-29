import { revokeWorkerEnrollmentContract } from '@/lib/api/contracts/workers'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { revokeWorkerEnrollment } from '@/lib/workers/application/enrollments'
import { workerFeatureAuth } from '@/lib/workers/route-gate'

export const DELETE = defineInternalJsonRoute({
  contract: revokeWorkerEnrollmentContract,
  operation: revokeWorkerEnrollment.operation,
  useCase: revokeWorkerEnrollment,
  auth: workerFeatureAuth(internalSessionAuth),
  rateLimit: internalRateLimits.user({
    bucketName: 'workers.enrollments.revoke',
    config: { maxTokens: 60, refillRate: 60, refillIntervalMs: 60_000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params }) => ({ workspaceId: params.id, enrollmentId: params.enrollmentId }),
})
