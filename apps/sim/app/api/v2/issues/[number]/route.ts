import {
  v2DeleteIssueContract,
  v2GetIssueContract,
  v2UpdateIssueContract,
} from '@/lib/api/contracts/v2/issues'
import {
  createV2ResourceConcealmentPolicy,
  defineV2JsonRoute,
  v2ApiKeyAuth,
  v2RateLimits,
} from '@/lib/api/server/routes'
import { deleteIssueUseCase, getIssueUseCase, updateIssueUseCase } from '@/lib/issues/application'
import { issueOperations } from '@/lib/issues/application/operations'

export const dynamic = 'force-dynamic'
export const revalidate = 0

const issueErrorPolicy = createV2ResourceConcealmentPolicy({ notFoundMessage: 'Issue not found' })

/** Read an issue with its child issues, comments and activity. */
export const GET = defineV2JsonRoute({
  contract: v2GetIssueContract,
  operation: issueOperations.get,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: issueErrorPolicy,
  mapInput: ({ params, query }) => ({ workspaceId: query.workspaceId, number: params.number }),
  useCase: getIssueUseCase,
  present: (data) => ({ data }),
})

/** Update selected fields of a workspace issue. */
export const PATCH = defineV2JsonRoute({
  contract: v2UpdateIssueContract,
  operation: issueOperations.update,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: issueErrorPolicy,
  mapInput: ({ params, query, body }) => ({
    workspaceId: query.workspaceId,
    number: params.number,
    data: body,
  }),
  useCase: updateIssueUseCase,
  present: (data) => ({ data }),
})

/** Delete a workspace issue by number. */
export const DELETE = defineV2JsonRoute({
  contract: v2DeleteIssueContract,
  operation: issueOperations.delete,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: issueErrorPolicy,
  mapInput: ({ params, query }) => ({ workspaceId: query.workspaceId, number: params.number }),
  useCase: deleteIssueUseCase,
  present: ({ success }) => ({ data: { deleted: success } }),
})
