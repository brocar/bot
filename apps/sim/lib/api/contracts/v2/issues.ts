import { z } from 'zod'
import {
  issueCommentInputSchema,
  issueDetailSchema,
  issueEntrySchema,
  issueFiltersSchema,
  issueInputSchema,
  issueListSchema,
  issueNumberSchema,
  issuePatchSchema,
  issueSchema,
} from '@/lib/api/contracts/issues'
import { workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { v2DataResponse, v2LimitSchema } from '@/lib/api/contracts/v2/shared'

const workspaceQuery = z.strictObject({
  workspaceId: workspaceIdSchema.describe('Workspace that owns the issues.'),
})
const issueParams = z.strictObject({
  number: issueNumberSchema.describe('Issue number in the workspace, without the # prefix.'),
})

/** A board includes the workspace label catalog even when no issues match the filters. */
export const v2ListIssuesContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/issues',
  query: workspaceQuery.extend({
    ...issueFiltersSchema.shape,
    limit: v2LimitSchema({ description: 'Maximum issues to return per page.' }),
  }),
  response: { mode: 'json', schema: v2DataResponse(issueListSchema) },
})

export const v2CreateIssueContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/issues',
  query: workspaceQuery,
  body: issueInputSchema,
  response: { mode: 'json', schema: v2DataResponse(issueSchema), status: 201 },
})

export const v2GetIssueContract = defineRouteContract({
  method: 'GET',
  path: '/api/v2/issues/[number]',
  params: issueParams,
  query: workspaceQuery,
  response: { mode: 'json', schema: v2DataResponse(issueDetailSchema) },
})

export const v2UpdateIssueContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/v2/issues/[number]',
  params: issueParams,
  query: workspaceQuery,
  body: issuePatchSchema,
  response: { mode: 'json', schema: v2DataResponse(issueSchema) },
})

export const v2DeleteIssueContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/v2/issues/[number]',
  params: issueParams,
  query: workspaceQuery,
  response: {
    mode: 'json',
    schema: v2DataResponse(
      z.object({ deleted: z.literal(true).describe('The issue was deleted.') })
    ),
  },
})

export const v2AddIssueCommentContract = defineRouteContract({
  method: 'POST',
  path: '/api/v2/issues/[number]/comments',
  params: issueParams,
  query: workspaceQuery,
  body: issueCommentInputSchema,
  response: { mode: 'json', schema: v2DataResponse(issueEntrySchema), status: 201 },
})
