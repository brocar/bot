import type { WorkerDevicePrincipal } from '@sim/auth/principal'
import { worker, workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'

/** Locks active canonical scope and the exact device identity before checking liveness. */
export async function lockWorkerDeviceIdentity(
  tx: DbTransaction,
  principal: WorkerDevicePrincipal
) {
  const [scope] = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.id, principal.workspaceId),
        isNull(workspace.archivedAt),
        isNull(workspace.retiredAt)
      )
    )
    .for('share')
    .limit(1)
  if (!scope) throw new OrchestrationError('unauthorized', 'Worker authentication failed')
  const identity = and(
    eq(worker.id, principal.workerId),
    eq(worker.workspaceId, scope.id),
    eq(worker.credentialHash, principal.credentialHash)
  )
  const [locked] = await tx
    .select({ id: worker.id })
    .from(worker)
    .where(identity)
    .for('update')
    .limit(1)
  if (!locked) throw new OrchestrationError('unauthorized', 'Worker authentication failed')
  return { workspaceId: scope.id, workerId: locked.id }
}
