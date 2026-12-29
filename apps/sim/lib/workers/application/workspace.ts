import type { SessionPrincipal } from '@sim/auth/principal'
import { member, workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { acquireOrganizationUserMutationLocks } from '@/lib/billing/organizations/membership'
import {
  authorizeWorkspaceOperation,
  type WorkspaceAuthorizationContext,
} from '@/lib/core/application/workspace-authorization'
import type { WorkspaceOperation } from '@/lib/core/application/workspace-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import {
  toWorkspaceApplicationContext,
  WORKSPACE_APPLICATION_CONTEXT_COLUMNS,
} from '@/lib/workspaces/application/context-row'

/** Locks member → workspace before the shared authorizer locks the actor's explicit grant. */
async function lockWorkerAdministrationWorkspace(
  tx: DbTransaction,
  userId: string,
  context: WorkspaceAuthorizationContext
) {
  await acquireOrganizationUserMutationLocks(tx, {
    userId,
    organizationIds: context.workspaceOrganizationId ? [context.workspaceOrganizationId] : [],
    organizationLock: 'shared',
  })
  if (context.workspaceOrganizationId) {
    await tx
      .select({ id: member.id })
      .from(member)
      .where(
        and(eq(member.organizationId, context.workspaceOrganizationId), eq(member.userId, userId))
      )
      .for('update')
      .limit(1)
  }
  const [row] = await tx
    .select(WORKSPACE_APPLICATION_CONTEXT_COLUMNS)
    .from(workspace)
    .where(and(eq(workspace.id, context.workspaceId), isNull(workspace.archivedAt)))
    .for('update')
    .limit(1)
  if (!row || row.organizationId !== context.workspaceOrganizationId) {
    throw new OrchestrationError('not_found', 'Workspace not found')
  }
  return toWorkspaceApplicationContext(row)
}

/** Reauthorizes administration under the locks protecting its reads, writes and audit. */
export async function authorizeWorkerAdministration(
  tx: DbTransaction,
  principal: SessionPrincipal,
  operation: WorkspaceOperation,
  context: WorkspaceAuthorizationContext,
  options: { allowRetired?: boolean } = {}
) {
  const current = await lockWorkerAdministrationWorkspace(tx, principal.userId, context)
  await authorizeWorkspaceOperation(principal, operation, current, {
    ...options,
    executor: tx,
    forUpdate: true,
  })
  return current
}
