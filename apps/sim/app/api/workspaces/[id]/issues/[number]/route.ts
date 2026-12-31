import {
  deleteIssueContract,
  getIssueContract,
  updateIssueContract,
} from '@/lib/api/contracts/issues'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  deleteIssueUseCase,
  getIssueUseCase,
  issueOperations,
  updateIssueUseCase,
} from '@/lib/issues/application'

export const GET = defineInternalJsonRoute({
  contract: getIssueContract,
  auth: internalSessionAuth,
  operation: issueOperations.get,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.read' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ workspaceId: params.id, number: params.number }),
  useCase: getIssueUseCase,
})

export const PATCH = defineInternalJsonRoute({
  contract: updateIssueContract,
  auth: internalSessionAuth,
  operation: issueOperations.update,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, number: params.number, data: body }),
  useCase: updateIssueUseCase,
})

export const DELETE = defineInternalJsonRoute({
  contract: deleteIssueContract,
  auth: internalSessionAuth,
  operation: issueOperations.delete,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ workspaceId: params.id, number: params.number }),
  useCase: deleteIssueUseCase,
})
