import { issue, issueActivity, issueComment, issueLabel } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, max, sql } from 'drizzle-orm'
import type { Issue, IssueInput, IssuePatch } from '@/lib/api/contracts/issues'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { defineIssueMutation, type MutationArgs } from '@/lib/issues/application/authorization'
import { issueOperations } from '@/lib/issues/application/operations'
import {
  activeIssues,
  type IssueTarget,
  MAX_CHILDREN,
  requireIssue,
  toEntry,
} from '@/lib/issues/application/queries'

interface CreateInput {
  workspaceId: string
  data: IssueInput
}

interface UpdateInput extends IssueTarget {
  data: IssuePatch
}

/** Resolve only supplied references. An unrelated edit need not reassign a departed member. */
async function resolveFields(
  { tx, workspaceId, input: { data } }: MutationArgs<CreateInput | UpdateInput>,
  current?: Issue
) {
  const { title, description, status, priority, assigneeId, dueDate, parentNumber } = data
  const labelIds = data.labelIds && [...new Set(data.labelIds)]
  if (labelIds?.length) {
    const matches = await tx.$count(
      issueLabel,
      and(eq(issueLabel.workspaceId, workspaceId), inArray(issueLabel.id, labelIds))
    )
    if (matches !== labelIds.length)
      throw new OrchestrationError('validation', 'Unknown issue label')
  }
  let parentId: string | null | undefined
  if (parentNumber === null) parentId = null
  if (parentNumber != null && parentNumber !== current?.parentNumber) {
    if (current?.parentNumber != null) {
      throw new OrchestrationError(
        'conflict',
        'Detach the current parent before linking another issue'
      )
    }
    parentId = await resolveParent(tx, workspaceId, parentNumber, current?.id)
  }
  return { title, description, status, priority, assigneeId, labelIds, dueDate, parentId }
}

async function resolveParent(
  tx: DbTransaction,
  workspaceId: string,
  number: number,
  currentId?: string
) {
  const [parent] = await tx
    .select({ id: issue.id })
    .from(issue)
    .where(and(activeIssues(workspaceId), eq(issue.number, number)))
    .limit(1)
  if (!parent) throw new OrchestrationError('validation', 'Unknown parent issue')
  if (currentId) {
    const [cycle] = await tx.execute(sql`
      WITH RECURSIVE ancestors AS (
        SELECT id, parent_id FROM ${issue} WHERE id = ${parent.id} AND workspace_id = ${workspaceId}
        UNION
        SELECT i.id, i.parent_id FROM ${issue} i JOIN ancestors a ON i.id = a.parent_id
        WHERE i.workspace_id = ${workspaceId} AND i.deleted_at IS NULL
      )
      SELECT 1 FROM ancestors WHERE id = ${currentId} LIMIT 1
    `)
    if (cycle) throw new OrchestrationError('validation', 'An issue cannot be its own ancestor')
  }
  const children = await tx.$count(
    issue,
    and(activeIssues(workspaceId), eq(issue.parentId, parent.id))
  )
  if (children >= MAX_CHILDREN)
    throw new OrchestrationError('validation', `An issue can have at most ${MAX_CHILDREN} children`)
  return parent.id
}

function describeChanges(current: Issue, patch: IssuePatch) {
  const changes: string[] = []
  if (patch.title !== undefined && patch.title !== current.title) changes.push('Changed the title')
  if (patch.description !== undefined && patch.description !== current.description)
    changes.push('Edited the description')
  if (patch.status !== undefined && patch.status !== current.status)
    changes.push(`Changed status to ${patch.status.replace('_', ' ')}`)
  if (patch.priority !== undefined && patch.priority !== current.priority)
    changes.push(patch.priority ? `Set priority to ${patch.priority}` : 'Removed priority')
  if (patch.assigneeId !== undefined && patch.assigneeId !== current.assigneeId)
    changes.push(patch.assigneeId ? 'Changed the assignee' : 'Unassigned the issue')
  if (
    patch.labelIds &&
    (patch.labelIds.length !== current.labelIds.length ||
      patch.labelIds.some((id, i) => id !== current.labelIds[i]))
  )
    changes.push('Updated labels')
  if (patch.dueDate !== undefined && patch.dueDate !== current.dueDate)
    changes.push(patch.dueDate ? `Set the due date to ${patch.dueDate}` : 'Removed the due date')
  if (patch.parentNumber !== undefined && patch.parentNumber !== current.parentNumber)
    changes.push(patch.parentNumber ? `Set parent to #${patch.parentNumber}` : 'Removed the parent')
  return changes.join('. ')
}

export const createIssueUseCase = defineIssueMutation(
  issueOperations.create,
  async (args: MutationArgs<CreateInput>) => {
    const {
      tx,
      workspaceId,
      input: { data },
      userId,
    } = args
    const fields = await resolveFields(args)
    // Deleted numbers remain reserved for existing issue links.
    const [last] = await tx
      .select({ number: max(issue.number) })
      .from(issue)
      .where(eq(issue.workspaceId, workspaceId))
    const number = (last.number ?? 0) + 1
    const id = generateId()
    await tx
      .insert(issue)
      .values({ ...fields, title: data.title, id, workspaceId, number, creatorId: userId })
    await tx
      .insert(issueActivity)
      .values({ id: generateId(), issueId: id, userId, body: 'Created the issue' })
    return {
      result: await requireIssue(tx, { workspaceId, number }),
      audit: { description: `Created issue #${number}`, metadata: { issueNumber: number } },
    }
  },
  (input) => input.data.assigneeId
)

export const updateIssueUseCase = defineIssueMutation(
  issueOperations.update,
  async (args: MutationArgs<UpdateInput>) => {
    const { tx, workspaceId, input, userId } = args
    const current = await requireIssue(tx, input)
    const fields = await resolveFields(args, current)
    const body = describeChanges(current, { ...input.data, labelIds: fields.labelIds })
    if (!body) return { result: current }
    await tx
      .update(issue)
      .set({ ...fields, updatedAt: new Date() })
      .where(and(activeIssues(workspaceId), eq(issue.id, current.id)))
    await tx.insert(issueActivity).values({ id: generateId(), issueId: current.id, userId, body })
    return {
      result: await requireIssue(tx, input),
      audit: {
        description: `Updated issue #${current.number}`,
        metadata: { issueNumber: current.number },
      },
    }
  },
  (input) => input.data.assigneeId
)

export const deleteIssueUseCase = defineIssueMutation(
  issueOperations.delete,
  async ({ tx, workspaceId, input, userId }: MutationArgs<IssueTarget>) => {
    const current = await requireIssue(tx, input)
    const now = new Date()
    const children = await tx
      .update(issue)
      .set({ parentId: null, updatedAt: now })
      .where(and(activeIssues(workspaceId), eq(issue.parentId, current.id)))
      .returning({ id: issue.id })
    if (children.length) {
      await tx.insert(issueActivity).values(
        children.map(({ id }) => ({
          id: generateId(),
          issueId: id,
          userId,
          body: `Deleted parent issue #${current.number}`,
        }))
      )
    }
    await tx
      .update(issue)
      .set({ deletedAt: now, updatedAt: now })
      .where(and(activeIssues(workspaceId), eq(issue.id, current.id)))
    return {
      result: { success: true as const },
      audit: {
        description: `Deleted issue #${current.number}`,
        metadata: { issueNumber: current.number },
      },
    }
  }
)

export const addIssueCommentUseCase = defineIssueMutation(
  issueOperations.addComment,
  async ({ tx, workspaceId, input, userId }: MutationArgs<IssueTarget & { body: string }>) => {
    const current = await requireIssue(tx, input)
    const [comment] = await tx
      .insert(issueComment)
      .values({ id: generateId(), issueId: current.id, userId, body: input.body })
      .returning()
    await tx
      .update(issue)
      .set({ updatedAt: new Date() })
      .where(and(activeIssues(workspaceId), eq(issue.id, current.id)))
    return {
      result: toEntry(comment),
      audit: {
        description: `Commented on issue #${current.number}`,
        metadata: { issueNumber: current.number },
      },
    }
  }
)
