import { joinWorkerContract } from '@/lib/api/contracts/workers'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
} from '@/lib/api/server/routes'
import { redeemWorkerEnrollment } from '@/lib/workers/application/devices'
import { workerEnrollmentAuth } from '@/lib/workers/route-auth'
import { workerFeatureAuth } from '@/lib/workers/route-gate'

export const POST = defineInternalJsonRoute({
  contract: joinWorkerContract,
  operation: redeemWorkerEnrollment.operation,
  useCase: redeemWorkerEnrollment,
  auth: workerFeatureAuth(workerEnrollmentAuth),
  rateLimit: internalRateLimits.principal({
    bucketName: 'workers.join',
    failClosed: true,
    subject: (principal) => {
      if (principal.kind !== 'worker_enrollment') throw new Error('Enrollment principal required')
      return principal.enrollmentId
    },
    config: { maxTokens: 10, refillRate: 10, refillIntervalMs: 60_000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  parseOptions: { maxBodyBytes: 4096 },
  mapInput: ({ body }) => body,
})
