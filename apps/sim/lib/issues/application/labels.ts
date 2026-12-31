import { issue, issueLabel } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, arrayContains, eq, ne, sql } from 'drizzle-orm'
import type { IssueLabelInput } from '@/lib/api/contracts/issues'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { defineIssueMutation, type MutationArgs } from '@/lib/issues/application/authorization'
import { issueOperations } from '@/lib/issues/application/operations'
import { activeIssues, MAX_LABELS } from '@/lib/issues/application/queries'

interface LabelTarget {
  workspaceId: string
  labelId: string
}

function targetLabel({ workspaceId, labelId }: LabelTarget) {
  return and(eq(issueLabel.workspaceId, workspaceId), eq(issueLabel.id, labelId))
}

async function checkLabelName(
  tx: DbTransaction,
  workspaceId: string,
  name: string,
  exceptId?: string
) {
  const [duplicate] = await tx
    .select({ id: issueLabel.id })
    .from(issueLabel)
    .where(
      and(
        eq(issueLabel.workspaceId, workspaceId),
        sql`lower(${issueLabel.name}) = lower(${name})`,
        exceptId ? ne(issueLabel.id, exceptId) : undefined
      )
    )
    .limit(1)
  if (duplicate) throw new OrchestrationError('conflict', 'A label with that name already exists')
}

export const createIssueLabelUseCase = defineIssueMutation(
  issueOperations.createLabel,
  async ({
    tx,
    workspaceId,
    input: {
      data: { name, color },
    },
  }: MutationArgs<{ workspaceId: string; data: IssueLabelInput }>) => {
    await checkLabelName(tx, workspaceId, name)
    const count = await tx.$count(issueLabel, eq(issueLabel.workspaceId, workspaceId))
    if (count >= MAX_LABELS)
      throw new OrchestrationError(
        'validation',
        `A workspace can have at most ${MAX_LABELS} issue labels`
      )
    const result = { id: generateId(), name, color }
    await tx.insert(issueLabel).values({ ...result, workspaceId })
    return {
      result,
      audit: { description: 'Created an issue label', metadata: { labelId: result.id } },
    }
  }
)

export const updateIssueLabelUseCase = defineIssueMutation(
  issueOperations.updateLabel,
  async ({ tx, workspaceId, input }: MutationArgs<LabelTarget & { data: IssueLabelInput }>) => {
    const [current] = await tx.select().from(issueLabel).where(targetLabel(input)).limit(1)
    if (!current) throw new OrchestrationError('not_found', 'Issue label not found')
    const { name, color } = input.data
    const result = { id: current.id, name, color }
    if (name === current.name && color === current.color) return { result }
    await checkLabelName(tx, workspaceId, name, current.id)
    await tx.update(issueLabel).set({ name, color }).where(targetLabel(input))
    return {
      result,
      audit: { description: 'Updated an issue label', metadata: { labelId: current.id } },
    }
  }
)

export const deleteIssueLabelUseCase = defineIssueMutation(
  issueOperations.deleteLabel,
  async ({ tx, workspaceId, input }: MutationArgs<LabelTarget>) => {
    const [deleted] = await tx
      .delete(issueLabel)
      .where(targetLabel(input))
      .returning({ id: issueLabel.id })
    if (!deleted) throw new OrchestrationError('not_found', 'Issue label not found')
    await tx
      .update(issue)
      .set({
        labelIds: sql`array_remove(${issue.labelIds}, ${deleted.id})`,
        updatedAt: new Date(),
      })
      .where(and(activeIssues(workspaceId), arrayContains(issue.labelIds, [deleted.id])))
    return {
      result: { success: true as const },
      audit: { description: 'Deleted an issue label', metadata: { labelId: deleted.id } },
    }
  }
)
