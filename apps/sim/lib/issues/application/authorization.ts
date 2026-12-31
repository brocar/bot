import { AuditAction, AuditResourceType } from '@sim/audit'
import { hasStandInSubject, resolvePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, permissions, workspace } from '@sim/db/schema'
import { resolveEffectiveWorkspacePermission } from '@sim/platform-authz/workspace'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import {
  authorizeWorkspaceOperation,
  defineAuthorizedWorkspaceUseCase,
  type WorkspaceAuthorizationContext,
  type WorkspaceDelegationPolicy,
  type WorkspaceOperation,
} from '@/lib/core/application'
import { isCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import {
  toWorkspaceApplicationContext,
  WORKSPACE_APPLICATION_CONTEXT_COLUMNS,
} from '@/lib/workspaces/application/context-row'

export const ISSUE_DELEGATION_AUDIENCE = 'sim:issues'

/** Only a workspace Chat invocation or an unscoped workflow run can act on issues. */
export const issueDelegation: WorkspaceDelegationPolicy<WorkspaceAuthorizationContext> = {
  audience: ISSUE_DELEGATION_AUDIENCE,
  isWithinScope(principal) {
    if (isCopilotWorkspaceInvocation(principal)) {
      return Object.keys(principal.resourceScope ?? {}).every((key) => key === 'chatId')
    }
    return (
      principal.serviceId === 'executor' &&
      principal.delegationContext?.kind === 'workflow_execution' &&
      !principal.resourceScope
    )
  },
}

interface IssueAudit {
  description: string
  metadata: { issueNumber: number } | { labelId: string }
}

interface MutationContext extends WorkspaceAuthorizationContext {
  audit?: IssueAudit
}

export interface MutationArgs<I> extends WorkspaceAuthorizationContext {
  tx: DbTransaction
  input: I
  userId: string | null
}

/** Serializes number allocation, relationship changes and label writes on the workspace row. */
export function defineIssueMutation<
  const O extends WorkspaceOperation<string, 'write'>,
  I extends { workspaceId: string },
  R,
>(
  operation: O,
  mutate: (args: MutationArgs<I>) => Promise<{ result: R; audit?: IssueAudit }>,
  assignee?: (input: I) => string | null | undefined
) {
  return defineAuthorizedWorkspaceUseCase<O, I, MutationContext, R>({
    operation,
    resolveContext: ({ input }) => resolveActiveWorkspaceApplicationContext(input.workspaceId),
    authorizationOptions: { delegation: issueDelegation },
    async execute({ principal, input, context }) {
      const { workspaceId, workspaceOrganizationId } = context
      const subject = resolvePrincipalSubjectUserId(principal)
      const userId = hasStandInSubject(principal) ? null : (subject ?? null)
      const { result, audit } = await db.transaction(async (tx) => {
        // Membership changes lock organization members before workspaces and explicit grants.
        const assigneeId = assignee?.(input)
        const members = [subject, assigneeId].filter((id) => id != null)
        if (workspaceOrganizationId && members.length) {
          await tx
            .select({ id: member.id })
            .from(member)
            .where(
              and(
                eq(member.organizationId, workspaceOrganizationId),
                inArray(member.userId, members)
              )
            )
            .orderBy(member.userId)
            .for('update')
        }
        const [row] = await tx
          .select(WORKSPACE_APPLICATION_CONTEXT_COLUMNS)
          .from(workspace)
          .where(and(eq(workspace.id, workspaceId), isNull(workspace.archivedAt)))
          .for('update')
          .limit(1)
        if (!row || row.organizationId !== workspaceOrganizationId) {
          throw new OrchestrationError('not_found', 'Workspace not found')
        }
        // The member picker lists explicit grants, not admins with only inherited access.
        const grants =
          assigneeId == null
            ? []
            : await tx
                .select({ userId: permissions.userId })
                .from(permissions)
                .where(
                  and(
                    eq(permissions.entityType, 'workspace'),
                    eq(permissions.entityId, workspaceId),
                    inArray(permissions.userId, members)
                  )
                )
                .orderBy(permissions.userId)
                .for('update')
        const current = toWorkspaceApplicationContext(row)
        await authorizeWorkspaceOperation(principal, operation, current, {
          delegation: issueDelegation,
          executor: tx,
          forUpdate: true,
        })
        if (assigneeId != null) {
          const eligible =
            grants.some((grant) => grant.userId === assigneeId) &&
            (await resolveEffectiveWorkspacePermission(
              assigneeId,
              workspaceId,
              workspaceOrganizationId,
              tx,
              { forUpdate: true }
            ))
          if (!eligible) {
            throw new OrchestrationError('validation', 'The assignee must be a workspace member')
          }
        }
        return mutate({ ...current, tx, input: { ...input, workspaceId }, userId })
      })
      context.audit = audit
      return result
    },
    projectAudit: ({ context }) =>
      context.audit
        ? {
            action: AuditAction.WORKSPACE_UPDATED,
            resourceType: AuditResourceType.WORKSPACE,
            resourceId: context.workspaceId,
            ...context.audit,
          }
        : [],
  })
}
