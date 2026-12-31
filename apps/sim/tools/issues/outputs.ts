import type { Issue, IssueEntry, IssueLabel } from '@/lib/api/contracts/issues'
import type { ToolOutputProperty } from '@/tools/types'

export const ISSUE_OUTPUT = {
  type: 'json',
  description: 'Workspace issue',
  properties: {
    id: { type: 'string', description: 'Issue ID' },
    number: { type: 'number', description: 'Issue number in this workspace' },
    title: { type: 'string', description: 'Issue title' },
    description: { type: 'string', description: 'Issue description' },
    status: { type: 'string', description: 'open, in_progress, or done' },
    priority: { type: 'string', description: 'low, medium, high, or urgent', nullable: true },
    assigneeId: { type: 'string', description: 'Assigned workspace member ID', nullable: true },
    creatorId: { type: 'string', description: 'Creator user ID', nullable: true },
    labelIds: { type: 'array', description: 'Assigned label IDs', items: { type: 'string' } },
    dueDate: { type: 'string', description: 'Due date (YYYY-MM-DD)', nullable: true },
    parentNumber: { type: 'number', description: 'Parent issue number', nullable: true },
    createdAt: { type: 'string', description: 'Creation timestamp' },
    updatedAt: { type: 'string', description: 'Last update timestamp' },
    childCount: { type: 'number', description: 'Number of child issues' },
    completedChildCount: { type: 'number', description: 'Number of completed child issues' },
  } satisfies Record<keyof Issue, ToolOutputProperty>,
} as const

export const ISSUE_LABELS_OUTPUT = {
  type: 'array',
  description: 'Labels available in this workspace',
  items: {
    type: 'json',
    properties: {
      id: { type: 'string', description: 'Label ID' },
      name: { type: 'string', description: 'Label name' },
      color: { type: 'string', description: 'Hex color' },
    } satisfies Record<keyof IssueLabel, ToolOutputProperty>,
  },
} as const

export const ISSUE_ENTRY_OUTPUT = {
  type: 'json',
  description: 'Issue comment or activity entry',
  properties: {
    id: { type: 'string', description: 'Entry ID' },
    body: { type: 'string', description: 'Entry text' },
    userId: { type: 'string', description: 'Author user ID', nullable: true },
    createdAt: { type: 'string', description: 'Creation timestamp' },
  } satisfies Record<keyof IssueEntry, ToolOutputProperty>,
} as const
