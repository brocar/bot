import { v2CreateIssueContract, v2ListIssuesContract } from '@/lib/api/contracts/v2/issues'
import {
  defineV2JsonRoute,
  v2ApiKeyAuth,
  v2OrchestrationErrorPolicy,
  v2RateLimits,
} from '@/lib/api/server/routes'
import { createIssueUseCase, listIssuesUseCase } from '@/lib/issues/application'
import { issueOperations } from '@/lib/issues/application/operations'

export const dynamic = 'force-dynamic'
export const revalidate = 0

/** Return one page of matching issues and the workspace label catalog. */
export const GET = defineV2JsonRoute({
  contract: v2ListIssuesContract,
  operation: issueOperations.list,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrchestrationErrorPolicy,
  mapInput: ({ query: { workspaceId, ...filters } }) => ({ workspaceId, filters }),
  useCase: listIssuesUseCase,
  present: (data) => ({ data }),
})

/** Create a workspace issue. */
export const POST = defineV2JsonRoute({
  contract: v2CreateIssueContract,
  operation: issueOperations.create,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrchestrationErrorPolicy,
  mapInput: ({ query, body }) => ({ workspaceId: query.workspaceId, data: body }),
  useCase: createIssueUseCase,
  present: (data) => ({ data }),
})
