import { v2AddIssueCommentContract } from '@/lib/api/contracts/v2/issues'
import {
  createV2ResourceConcealmentPolicy,
  defineV2JsonRoute,
  v2ApiKeyAuth,
  v2RateLimits,
} from '@/lib/api/server/routes'
import { addIssueCommentUseCase } from '@/lib/issues/application'
import { issueOperations } from '@/lib/issues/application/operations'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/** Add a comment to a workspace issue. */
export const POST = defineV2JsonRoute({
  contract: v2AddIssueCommentContract,
  operation: issueOperations.addComment,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: createV2ResourceConcealmentPolicy({ notFoundMessage: 'Issue not found' }),
  mapInput: ({ params, query, body }) => ({
    workspaceId: query.workspaceId,
    number: params.number,
    body: body.body,
  }),
  useCase: addIssueCommentUseCase,
  present: (data) => ({ data }),
})
