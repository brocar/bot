import { db } from '@sim/db'
import { issue, issueActivity, issueComment, issueLabel } from '@sim/db/schema'
import { escapeLikePattern } from '@sim/utils/string'
import { and, arrayContains, asc, count, desc, eq, ilike, isNull, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import {
  type Issue,
  type IssueDetail,
  type IssueEntry,
  type IssueFilters,
  type IssueList,
  issuePrioritySchema,
  issueStatusSchema,
} from '@/lib/api/contracts/issues'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { issueDelegation } from '@/lib/issues/application/authorization'
import { issueOperations } from '@/lib/issues/application/operations'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

export const MAX_CHILDREN = 100
export const MAX_LABELS = 100
const ENTRY_LIMIT = 100

export interface IssueTarget {
  workspaceId: string
  number: number
}

export function activeIssues(workspaceId: string) {
  return and(eq(issue.workspaceId, workspaceId), isNull(issue.deletedAt))
}

/** Count all active direct children, not just those matching the current page or filters. */
function issueQuery(tx: DbTransaction) {
  const parent = alias(issue, 'parent')
  const child = alias(issue, 'child')
  const progress = tx
    .select({
      total: count().as('total'),
      completed: sql<number>`count(*) filter (where ${child.status} = 'done')::int`.as('completed'),
    })
    .from(child)
    .where(
      and(
        eq(child.workspaceId, issue.workspaceId),
        eq(child.parentId, issue.id),
        isNull(child.deletedAt)
      )
    )
    .as('progress')
  return tx
    .select({
      id: issue.id,
      number: issue.number,
      title: issue.title,
      description: issue.description,
      status: issue.status,
      priority: issue.priority,
      assigneeId: issue.assigneeId,
      creatorId: issue.creatorId,
      labelIds: issue.labelIds,
      dueDate: issue.dueDate,
      parentNumber: parent.number,
      createdAt: issue.createdAt,
      updatedAt: issue.updatedAt,
      childCount: progress.total,
      completedChildCount: progress.completed,
    })
    .from(issue)
    .leftJoin(
      parent,
      and(
        eq(parent.id, issue.parentId),
        eq(parent.workspaceId, issue.workspaceId),
        isNull(parent.deletedAt)
      )
    )
    .innerJoinLateral(progress, sql`true`)
}

function toIssue(row: Awaited<ReturnType<typeof issueQuery>>[number]): Issue {
  return {
    ...row,
    status: issueStatusSchema.parse(row.status),
    priority: row.priority === null ? null : issuePrioritySchema.parse(row.priority),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export function toEntry({
  id,
  body,
  userId,
  createdAt,
}: typeof issueComment.$inferSelect): IssueEntry {
  return { id, body, userId, createdAt: createdAt.toISOString() }
}

export async function requireIssue(tx: DbTransaction, { workspaceId, number }: IssueTarget) {
  const [row] = await issueQuery(tx)
    .where(and(activeIssues(workspaceId), eq(issue.number, number)))
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Issue not found')
  return toIssue(row)
}

function listLabels(tx: DbTransaction, workspaceId: string) {
  return tx
    .select({ id: issueLabel.id, name: issueLabel.name, color: issueLabel.color })
    .from(issueLabel)
    .where(eq(issueLabel.workspaceId, workspaceId))
    .orderBy(asc(issueLabel.name))
    .limit(MAX_LABELS)
}

export const listIssuesUseCase = defineAuthorizedWorkspaceUseCase({
  operation: issueOperations.list,
  resolveContext: ({ input }: { input: { workspaceId: string; filters: IssueFilters } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: { delegation: issueDelegation },
  async execute({ input: { filters }, context: { workspaceId } }): Promise<IssueList> {
    const {
      page = 1,
      limit = 50,
      status,
      assigneeId,
      labelId,
      search,
      sort = 'updatedAt',
      dir,
    } = filters
    const order = dir === 'asc' ? asc : desc
    return db.transaction(
      async (tx) => {
        const rows = await issueQuery(tx)
          .where(
            and(
              activeIssues(workspaceId),
              status && eq(issue.status, status),
              assigneeId ? eq(issue.assigneeId, assigneeId) : undefined,
              labelId ? arrayContains(issue.labelIds, [labelId]) : undefined,
              search
                ? or(
                    ilike(issue.title, `%${escapeLikePattern(search)}%`),
                    eq(sql`'#' || ${issue.number}`, search)
                  )
                : undefined
            )
          )
          .orderBy(order(issue[sort]), order(issue.id))
          .limit(limit + 1)
          .offset((page - 1) * limit)
        return {
          issues: rows.slice(0, limit).map(toIssue),
          labels: await listLabels(tx, workspaceId),
          hasMore: rows.length > limit,
        }
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    )
  },
})

async function latestEntries(
  tx: DbTransaction,
  table: typeof issueComment | typeof issueActivity,
  issueId: string
) {
  const rows = await tx
    .select()
    .from(table)
    .where(eq(table.issueId, issueId))
    .orderBy(desc(table.createdAt), desc(table.id))
    .limit(ENTRY_LIMIT + 1)
  return {
    entries: rows.slice(0, ENTRY_LIMIT).reverse().map(toEntry),
    truncated: rows.length > ENTRY_LIMIT,
  }
}

export const getIssueUseCase = defineAuthorizedWorkspaceUseCase({
  operation: issueOperations.get,
  resolveContext: ({ input }: { input: IssueTarget }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: { delegation: issueDelegation },
  async execute({ input, context: { workspaceId } }): Promise<IssueDetail> {
    return db.transaction(
      async (tx) => {
        const current = await requireIssue(tx, { workspaceId, number: input.number })
        const children = await issueQuery(tx)
          .where(and(activeIssues(workspaceId), eq(issue.parentId, current.id)))
          .orderBy(asc(issue.number))
          .limit(MAX_CHILDREN)
        const comments = await latestEntries(tx, issueComment, current.id)
        const activity = await latestEntries(tx, issueActivity, current.id)
        return {
          issue: current,
          labels: await listLabels(tx, workspaceId),
          children: children.map(toIssue),
          comments: comments.entries,
          commentsTruncated: comments.truncated,
          activity: activity.entries,
          activityTruncated: activity.truncated,
        }
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    )
  },
})
