import {
  v2AddIssueCommentContract,
  v2CreateIssueContract,
  v2DeleteIssueContract,
  v2GetIssueContract,
  v2ListIssuesContract,
  v2UpdateIssueContract,
} from '@/lib/api/contracts/v2/issues'
import {
  documentedSchema,
  RATE_LIMIT_HEADERS,
  RESOURCE_ERRORS,
} from '@/lib/api/contracts/v2/openapi/shared'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'
import { issueOperations } from '@/lib/issues/application/operations'

const issueRoute = { tags: ['Issues'], errors: RESOURCE_ERRORS } as const
const query = documentedSchema(
  v2GetIssueContract.query,
  'IssueWorkspaceQuery',
  'Issue workspace',
  'Workspace that owns the issues.'
)
const params = documentedSchema(
  v2GetIssueContract.params,
  'IssueParams',
  'Issue parameters',
  'Issue number within the workspace.'
)

/** Workspace issue operations exposed through the public API and CLI. */
export const issueOpenApiRoutes = [
  defineOpenApiRoute(
    v2ListIssuesContract,
    {
      ...issueRoute,
      applicationOperation: issueOperations.list,
      operationId: 'listIssues',
      summary: 'List issues and workspace labels',
      description:
        'List matching issues, including child issues, most recently updated first. Increment `page` while `hasMore` is true. Labels include the full workspace catalog even when no issues match.',
      success: { description: 'Issue board and workspace labels.', headers: RATE_LIMIT_HEADERS },
    },
    {
      query: documentedSchema(
        v2ListIssuesContract.query,
        'ListIssuesQuery',
        'List issues query',
        'Workspace, filters and page controls.'
      ),
      response: documentedSchema(
        v2ListIssuesContract.response.schema,
        'ListIssuesResponse',
        'List issues response',
        'One page of issues and all workspace labels.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2CreateIssueContract,
    {
      ...issueRoute,
      applicationOperation: issueOperations.create,
      operationId: 'createIssue',
      summary: 'Create issue',
      description: 'Create a workspace issue. Set `parentNumber` to create a child issue.',
      success: { description: 'Created issue.', headers: RATE_LIMIT_HEADERS },
    },
    {
      query,
      body: documentedSchema(
        v2CreateIssueContract.body,
        'CreateIssueBody',
        'Create issue request',
        'Initial issue fields.',
        [{ title: 'Review release notes', priority: 'high' }]
      ),
      response: documentedSchema(
        v2CreateIssueContract.response.schema,
        'CreateIssueResponse',
        'Create issue response',
        'Created issue with its assigned number.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2GetIssueContract,
    {
      ...issueRoute,
      applicationOperation: issueOperations.get,
      operationId: 'getIssue',
      summary: 'Get issue',
      description:
        'Get an issue with its children, labels, recent comments and activity. Check `commentsTruncated` and `activityTruncated` for omitted history.',
      success: { description: 'Issue details and recent history.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params,
      query,
      response: documentedSchema(
        v2GetIssueContract.response.schema,
        'GetIssueResponse',
        'Get issue response',
        'Issue details and recent history.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2UpdateIssueContract,
    {
      ...issueRoute,
      applicationOperation: issueOperations.update,
      operationId: 'updateIssue',
      summary: 'Update issue',
      description:
        'Update one or more issue fields. Omitted fields remain unchanged. Set nullable fields to null to clear them, or send an empty `labelIds` array to remove all labels.',
      success: { description: 'Updated issue.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params,
      query,
      body: documentedSchema(
        v2UpdateIssueContract.body,
        'UpdateIssueBody',
        'Update issue request',
        'Fields to change.',
        [{ status: 'done' }]
      ),
      response: documentedSchema(
        v2UpdateIssueContract.response.schema,
        'UpdateIssueResponse',
        'Update issue response',
        'Issue after the changes.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2DeleteIssueContract,
    {
      ...issueRoute,
      applicationOperation: issueOperations.delete,
      operationId: 'deleteIssue',
      summary: 'Delete issue',
      description: 'Delete an issue. Its direct children become top-level issues.',
      success: { description: 'Deletion confirmation.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params,
      query,
      response: documentedSchema(
        v2DeleteIssueContract.response.schema,
        'DeleteIssueResponse',
        'Delete issue response',
        'Deletion confirmation.'
      ),
    }
  ),
  defineOpenApiRoute(
    v2AddIssueCommentContract,
    {
      ...issueRoute,
      applicationOperation: issueOperations.addComment,
      operationId: 'addIssueComment',
      summary: 'Add issue comment',
      description: 'Add a comment to an issue. Repeating the request adds another comment.',
      success: { description: 'Created comment.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params,
      query,
      body: documentedSchema(
        v2AddIssueCommentContract.body,
        'AddIssueCommentBody',
        'Add issue comment request',
        'Comment to add.'
      ),
      response: documentedSchema(
        v2AddIssueCommentContract.response.schema,
        'AddIssueCommentResponse',
        'Add issue comment response',
        'New comment on the issue.'
      ),
    }
  ),
] as const
