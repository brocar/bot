import type { IssueEntry } from '@/lib/api/contracts/issues'
import { ISSUE_ENTRY_OUTPUT } from '@/tools/issues/outputs'
import { ISSUE_NUMBER_PARAM } from '@/tools/issues/params'
import type { InternalToolConfig } from '@/tools/types'

export const issuesCommentTool: InternalToolConfig<
  { number: number; body: string },
  { success: boolean; output: { comment: IssueEntry } }
> = {
  id: 'issues_comment',
  name: 'Add Issue Comment',
  description: 'Post a comment on an issue in the current Sim workspace by issue number.',
  version: '1.0.0',
  effect: 'write',
  params: {
    number: ISSUE_NUMBER_PARAM,
    body: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Comment text',
    },
  },
  operation: { input: ({ number, body }) => ({ number, body }) },
  transformResponse: async (response) => response.json(),
  outputs: { comment: ISSUE_ENTRY_OUTPUT },
}
