import { issueWorkerEnrollmentContract } from '@/lib/api/contracts/workers'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { issueWorkerEnrollment } from '@/lib/workers/application/enrollments'
import { workerFeatureAuth } from '@/lib/workers/route-gate'

export const POST = defineInternalJsonRoute({
  contract: issueWorkerEnrollmentContract,
  operation: issueWorkerEnrollment.operation,
  useCase: issueWorkerEnrollment,
  auth: workerFeatureAuth(internalSessionAuth),
  rateLimit: internalRateLimits.user({
    bucketName: 'workers.enrollments.issue',
    config: { maxTokens: 10, refillRate: 10, refillIntervalMs: 60_000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  parseOptions: { maxBodyBytes: 1024 },
  mapInput: ({ params }) => ({ workspaceId: params.id }),
})
