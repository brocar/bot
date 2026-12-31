import { z } from 'zod'
import { workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

const id = z.string().trim().min(1).max(255)
const number = z.int().positive().max(2147483647)
export const issueNumberSchema = z.coerce.number().pipe(number)
export const issueStatusSchema = z.enum(['open', 'in_progress', 'done'])
export const issuePrioritySchema = z.enum(['low', 'medium', 'high', 'urgent'])
export const issueFiltersSchema = z.object({
  search: z
    .string()
    .trim()
    .max(256)
    .optional()
    .describe('Search by title or issue number, such as #42.'),
  status: issueStatusSchema.optional().describe('Filter by issue status.'),
  assigneeId: id.optional().describe('Filter by the assigned workspace member’s user ID.'),
  labelId: id.optional().describe('Filter by a label ID from List issues.'),
  page: z.coerce
    .number()
    .int()
    .min(1)
    .max(1000000)
    .optional()
    .describe('Page number, starting at 1.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe('Issues per page. Defaults to 50.'),
})
const issueLabelInputSchema = z.strictObject({
  name: z.string().trim().min(1).max(64).describe('Label name.'),
  color: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .describe('Label color in #RRGGBB format.'),
})
const issueLabelSchema = issueLabelInputSchema.extend({ id: id.describe('Label ID.') })
export const issueInputSchema = z.strictObject({
  title: z.string().trim().min(1).max(500).describe('Issue title.'),
  description: z.string().max(50000).optional().describe('Issue description.'),
  status: issueStatusSchema.optional().describe('Issue status.'),
  priority: issuePrioritySchema
    .nullable()
    .optional()
    .describe('Issue priority: low, medium, high, urgent, or null for none.'),
  assigneeId: id
    .nullable()
    .optional()
    .describe('Workspace member’s user ID, or null for unassigned.'),
  labelIds: z.array(id).max(100).optional().describe('Complete set of label IDs from List issues.'),
  dueDate: z.iso
    .date()
    .nullable()
    .optional()
    .describe('Due date in YYYY-MM-DD format, or null for none.'),
  parentNumber: number
    .nullable()
    .optional()
    .describe('Parent issue number, or null for a top-level issue.'),
})
export const issuePatchSchema = issueInputSchema
  .partial()
  .refine((value) => Object.keys(value).length > 0, 'Specify at least one field')
export const issueSchema = issueInputSchema.required().extend({
  id: id.describe('Issue ID.'),
  number: number.describe('Issue number within the workspace.'),
  creatorId: id.nullable().describe('Creator’s user ID, if available.'),
  createdAt: z.string().describe('Time the issue was created.'),
  updatedAt: z.string().describe('Time the issue was last updated.'),
  childCount: z.int().nonnegative().describe('Number of child issues.'),
  completedChildCount: z.int().nonnegative().describe('Number of completed child issues.'),
})
export const issueCommentInputSchema = z.strictObject({
  body: z.string().trim().min(1).max(20000).describe('Comment text.'),
})
export const issueEntrySchema = z.object({
  id: id.describe('Entry ID.'),
  body: z.string().describe('Comment or activity text.'),
  userId: id.nullable().describe('Author’s user ID, if available.'),
  createdAt: z.string().describe('Time the entry was created.'),
})
const labels = z.array(issueLabelSchema).describe('All issue labels in the workspace.')
export const issueListSchema = z.object({
  issues: z.array(issueSchema).describe('Matching issues, including child issues.'),
  labels,
  hasMore: z.boolean().describe('Whether another page of matching issues is available.'),
})
export const issueDetailSchema = z.object({
  issue: issueSchema.describe('Requested issue.'),
  labels,
  children: z.array(issueSchema).describe('Child issues.'),
  comments: z.array(issueEntrySchema).describe('Comments on the issue.'),
  activity: z.array(issueEntrySchema).describe('Recorded changes to the issue.'),
  commentsTruncated: z.boolean().describe('Whether additional comments were omitted.'),
  activityTruncated: z.boolean().describe('Whether additional activity was omitted.'),
})
export type Issue = z.infer<typeof issueSchema>
export type IssueInput = z.infer<typeof issueInputSchema>
export type IssuePatch = z.infer<typeof issuePatchSchema>
export const issueSortSchema = z.enum(['title', 'number', 'status', 'dueDate', 'updatedAt'])
const issueListQuery = issueFiltersSchema.extend({
  sort: issueSortSchema.optional(),
  dir: z.enum(['asc', 'desc']).optional(),
})
export type IssueFilters = z.infer<typeof issueListQuery>
export type IssueList = z.infer<typeof issueListSchema>
export type IssueDetail = z.infer<typeof issueDetailSchema>
export type IssueEntry = z.infer<typeof issueEntrySchema>
export type IssueLabel = z.infer<typeof issueLabelSchema>
export type IssueLabelInput = z.infer<typeof issueLabelInputSchema>

const workspace = z.object({ id: workspaceIdSchema })
const issue = workspace.extend({ number: issueNumberSchema })
const label = workspace.extend({ labelId: id })
const deleted = z.object({ success: z.literal(true) })

export const listIssuesContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/issues',
  params: workspace,
  query: issueListQuery,
  response: { mode: 'json', schema: issueListSchema },
})
export const createIssueContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/issues',
  params: workspace,
  body: issueInputSchema,
  response: { mode: 'json', schema: issueSchema },
})
export const getIssueContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/issues/[number]',
  params: issue,
  response: { mode: 'json', schema: issueDetailSchema },
})
export const updateIssueContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/workspaces/[id]/issues/[number]',
  params: issue,
  body: issuePatchSchema,
  response: { mode: 'json', schema: issueSchema },
})
export const deleteIssueContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/issues/[number]',
  params: issue,
  response: { mode: 'json', schema: deleted },
})
export const addIssueCommentContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/issues/[number]/comments',
  params: issue,
  body: issueCommentInputSchema,
  response: { mode: 'json', schema: issueEntrySchema },
})
export const createIssueLabelContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/issues/labels',
  params: workspace,
  body: issueLabelInputSchema,
  response: { mode: 'json', schema: issueLabelSchema },
})
export const updateIssueLabelContract = defineRouteContract({
  method: 'PATCH',
  path: '/api/workspaces/[id]/issues/labels/[labelId]',
  params: label,
  body: issueLabelInputSchema,
  response: { mode: 'json', schema: issueLabelSchema },
})
export const deleteIssueLabelContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/issues/labels/[labelId]',
  params: label,
  response: { mode: 'json', schema: deleted },
})
