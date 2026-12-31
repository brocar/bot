import { deleteIssueLabelContract, updateIssueLabelContract } from '@/lib/api/contracts/issues'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  deleteIssueLabelUseCase,
  issueOperations,
  updateIssueLabelUseCase,
} from '@/lib/issues/application'

export const PATCH = defineInternalJsonRoute({
  contract: updateIssueLabelContract,
  auth: internalSessionAuth,
  operation: issueOperations.updateLabel,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, labelId: params.labelId, data: body }),
  useCase: updateIssueLabelUseCase,
})

export const DELETE = defineInternalJsonRoute({
  contract: deleteIssueLabelContract,
  auth: internalSessionAuth,
  operation: issueOperations.deleteLabel,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ workspaceId: params.id, labelId: params.labelId }),
  useCase: deleteIssueLabelUseCase,
})
