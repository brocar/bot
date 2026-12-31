import { filterUndefined } from '@sim/utils/object'
import type { IssuePatch } from '@/lib/api/contracts/issues'

export const ISSUE_NUMBER_PARAM = {
  type: 'number',
  required: true,
  visibility: 'user-or-llm',
  description: 'Issue number in this workspace, without the # prefix',
} as const

export const ISSUE_FIELDS = {
  title: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Issue title',
  },
  description: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Issue description',
  },
  status: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Issue status: open, in_progress, or done',
  },
  priority: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Priority: low, medium, high, or urgent',
  },
  assigneeId: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'User ID of the workspace member to assign',
  },
  labelIds: {
    type: 'array',
    items: { type: 'string' },
    maxItems: 100,
    required: false,
    visibility: 'user-or-llm',
    description: 'Label IDs from List Issues. Replaces all labels; pass [] to remove them.',
  },
  dueDate: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'Due date in YYYY-MM-DD format',
  },
  parentNumber: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Number of the parent issue in this workspace',
  },
} as const

/** Keep execution metadata out of the write and leave omitted fields unchanged. */
export function issueFields(params: IssuePatch) {
  const { title, description, status, priority, assigneeId, labelIds, dueDate, parentNumber } =
    params
  return filterUndefined({
    title,
    description,
    status,
    priority,
    assigneeId,
    labelIds,
    dueDate,
    parentNumber,
  })
}
