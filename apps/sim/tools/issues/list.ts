import type { IssueFilters, IssueList } from '@/lib/api/contracts/issues'
import { ISSUE_LABELS_OUTPUT, ISSUE_OUTPUT } from '@/tools/issues/outputs'
import { ISSUE_FIELDS } from '@/tools/issues/params'
import type { InternalToolConfig } from '@/tools/types'

export const issuesListTool: InternalToolConfig<
  IssueFilters,
  { success: boolean; output: IssueList }
> = {
  id: 'issues_list',
  name: 'List Issues',
  description:
    'List issues, including child issues, and available labels in the current Sim workspace.',
  version: '1.0.0',
  effect: 'read',
  params: {
    search: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Search by title or issue number, e.g. #42',
    },
    status: ISSUE_FIELDS.status,
    assigneeId: { ...ISSUE_FIELDS.assigneeId, description: 'Filter by assigned user ID' },
    labelId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Filter by label ID',
    },
    page: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Page number, starting at 1',
    },
    limit: {
      type: 'number',
      required: false,
      visibility: 'user-or-llm',
      description: 'Issues per page (1–100, default 50)',
    },
  },
  operation: {
    input: ({ search, status, assigneeId, labelId, page, limit }) => ({
      search,
      status,
      assigneeId,
      labelId,
      page,
      limit,
    }),
  },
  transformResponse: async (response) => response.json(),
  outputs: {
    issues: { type: 'array', description: 'Matching issues on this page', items: ISSUE_OUTPUT },
    labels: ISSUE_LABELS_OUTPUT,
    hasMore: { type: 'boolean', description: 'Whether another page is available' },
  },
}
