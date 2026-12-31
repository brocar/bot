import type { Issue, IssueInput } from '@/lib/api/contracts/issues'
import { ISSUE_OUTPUT } from '@/tools/issues/outputs'
import { ISSUE_FIELDS, issueFields } from '@/tools/issues/params'
import type { InternalToolConfig } from '@/tools/types'

export const issuesCreateTool: InternalToolConfig<
  IssueInput,
  { success: boolean; output: { issue: Issue } }
> = {
  id: 'issues_create',
  name: 'Create Issue',
  description: 'Create an issue in the current Sim workspace, optionally under a parent issue.',
  version: '1.0.0',
  effect: 'write',
  params: { ...ISSUE_FIELDS, title: { ...ISSUE_FIELDS.title, required: true } },
  operation: { input: issueFields },
  transformResponse: async (response) => response.json(),
  outputs: { issue: ISSUE_OUTPUT },
}
