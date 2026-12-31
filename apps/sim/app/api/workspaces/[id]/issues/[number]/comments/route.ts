import { addIssueCommentContract } from '@/lib/api/contracts/issues'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { addIssueCommentUseCase, issueOperations } from '@/lib/issues/application'

export const POST = defineInternalJsonRoute({
  contract: addIssueCommentContract,
  auth: internalSessionAuth,
  operation: issueOperations.addComment,
  rateLimit: internalRateLimits.user({ bucketName: 'workspace-issues.write' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({
    workspaceId: params.id,
    number: params.number,
    body: body.body,
  }),
  useCase: addIssueCommentUseCase,
})
