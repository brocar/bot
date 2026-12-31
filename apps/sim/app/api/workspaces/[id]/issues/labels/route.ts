import { createIssueLabelContract } from '@/lib/api/contracts/issues'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { createIssueLabelUseCase, issueOperations } from '@/lib/issues/application'

export const POST = defineInternalJsonRoute({
  contract: createIssueLabelContract,
  auth: internalSessionAuth,
  operation: issueOperations.createLabel,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, data: body }),
  useCase: createIssueLabelUseCase,
})
