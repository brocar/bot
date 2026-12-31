import { ISSUE_NUMBER_PARAM } from '@/tools/issues/params'
import type { InternalToolConfig } from '@/tools/types'

export const issuesDeleteTool: InternalToolConfig<
  { number: number },
  { success: boolean; output: { success: boolean } }
> = {
  id: 'issues_delete',
  name: 'Delete Issue',
  description: 'Delete an issue by number from the current Sim workspace.',
  version: '1.0.0',
  effect: 'write',
  params: { number: ISSUE_NUMBER_PARAM },
  operation: { input: ({ number }) => ({ number }) },
  transformResponse: async (response) => response.json(),
  outputs: { success: { type: 'boolean', description: 'Whether the issue was deleted' } },
}
