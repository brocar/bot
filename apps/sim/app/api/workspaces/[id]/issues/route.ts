import { createIssueContract, listIssuesContract } from '@/lib/api/contracts/issues'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { createIssueUseCase, issueOperations, listIssuesUseCase } from '@/lib/issues/application'

export const GET = defineInternalJsonRoute({
  contract: listIssuesContract,
  auth: internalSessionAuth,
  operation: issueOperations.list,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.read' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({ workspaceId: params.id, filters: query }),
  useCase: listIssuesUseCase,
})

export const POST = defineInternalJsonRoute({
  contract: createIssueContract,
  auth: internalSessionAuth,
  operation: issueOperations.create,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ workspaceId: params.id, data: body }),
  useCase: createIssueUseCase,
})
