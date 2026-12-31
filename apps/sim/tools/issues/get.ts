import type { IssueDetail } from '@/lib/api/contracts/issues'
import { ISSUE_ENTRY_OUTPUT, ISSUE_LABELS_OUTPUT, ISSUE_OUTPUT } from '@/tools/issues/outputs'
import { ISSUE_NUMBER_PARAM } from '@/tools/issues/params'
import type { InternalToolConfig } from '@/tools/types'

export const issuesGetTool: InternalToolConfig<
  { number: number },
  { success: boolean; output: IssueDetail }
> = {
  id: 'issues_get',
  name: 'Get Issue',
  description: 'Get a Sim workspace issue by number with its child issues, comments, and activity.',
  version: '1.0.0',
  effect: 'read',
  params: { number: ISSUE_NUMBER_PARAM },
  operation: { input: ({ number }) => ({ number }) },
  transformResponse: async (response) => response.json(),
  outputs: {
    issue: ISSUE_OUTPUT,
    labels: ISSUE_LABELS_OUTPUT,
    children: { type: 'array', description: 'Child issues', items: ISSUE_OUTPUT },
    comments: { type: 'array', description: 'Issue comments', items: ISSUE_ENTRY_OUTPUT },
    activity: { type: 'array', description: 'Issue activity', items: ISSUE_ENTRY_OUTPUT },
    commentsTruncated: { type: 'boolean', description: 'Whether older comments were omitted' },
    activityTruncated: { type: 'boolean', description: 'Whether older activity was omitted' },
  },
}
