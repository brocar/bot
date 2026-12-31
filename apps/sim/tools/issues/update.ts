import type { Issue, IssuePatch } from '@/lib/api/contracts/issues'
import { ISSUE_OUTPUT } from '@/tools/issues/outputs'
import { ISSUE_FIELDS, ISSUE_NUMBER_PARAM, issueFields } from '@/tools/issues/params'
import type { InternalToolConfig } from '@/tools/types'

export const issuesUpdateTool: InternalToolConfig<
  IssuePatch & { number: number },
  { success: boolean; output: { issue: Issue } }
> = {
  id: 'issues_update',
  name: 'Update Issue',
  description: 'Update a Sim workspace issue by number. Only supplied fields change.',
  version: '1.0.0',
  effect: 'write',
  params: { number: ISSUE_NUMBER_PARAM, ...ISSUE_FIELDS },
  operation: { input: (params) => ({ number: params.number, data: issueFields(params) }) },
  transformResponse: async (response) => response.json(),
  outputs: { issue: ISSUE_OUTPUT },
}
