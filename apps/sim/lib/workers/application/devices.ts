import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { worker, workerEnrollment, workspace } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { generateSecureToken } from '@sim/security/tokens'
import { generateId } from '@sim/utils/id'
import { WORKER_PROTOCOL_VERSION, workerMessageSchemas } from '@sim/worker-protocol'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import type { z } from 'zod'
import {
  defineAuthorizedWorkspaceUseCase,
  recordUseCaseAuditTx,
} from '@/lib/core/application/authorized-workspace-use-case'
import { assertOperationPrincipal, type OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { workerDeviceOperations } from '@/lib/workers/application/operations'
import { authorizeWorkerAdministration } from '@/lib/workers/application/workspace'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

type JoinInput = z.infer<(typeof workerMessageSchemas)['join-request']>
type JoinResult = z.infer<(typeof workerMessageSchemas)['join-response']>
type IdentityResult = Omit<JoinResult, 'deviceCredential'>

/** Consumes a code exactly once, with its device and actorless audit in the same transaction. */
export const redeemWorkerEnrollment: OperationUseCase<
  typeof workerDeviceOperations.redeem,
  JoinInput,
  JoinResult
> = {
  operation: workerDeviceOperations.redeem,
  async execute({ principal, input, request }) {
    assertOperationPrincipal(principal, workerDeviceOperations.redeem)
    const parsed = workerMessageSchemas['join-request'].safeParse(input)
    if (!parsed.success) throw new OrchestrationError('validation', 'Invalid worker join request')
    if (sha256Hex(parsed.data.enrollmentCode) !== principal.codeHash) {
      throw new OrchestrationError('unauthorized', 'Worker authentication failed')
    }
    return db.transaction(async (tx) => {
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
        .for('update')
        .limit(1)
      if (!scope) throw new OrchestrationError('unauthorized', 'Worker authentication failed')
      const enrollmentScope = and(
        eq(workerEnrollment.id, principal.enrollmentId),
        eq(workerEnrollment.workspaceId, scope.id),
        eq(workerEnrollment.codeHash, principal.codeHash)
      )
      const [enrollment] = await tx
        .select({ id: workerEnrollment.id })
        .from(workerEnrollment)
        .where(enrollmentScope)
        .for('update')
        .limit(1)
      if (!enrollment) throw new OrchestrationError('unauthorized', 'Worker authentication failed')
      const workerId = generateId()
      const deviceCredential = `swd_${generateSecureToken(32)}`
      await tx.insert(worker).values({
        id: workerId,
        workspaceId: scope.id,
        name: parsed.data.device.name,
        platform: parsed.data.device.platform,
        capabilities: parsed.data.device.capabilities,
        directories: [],
        credentialHash: sha256Hex(deviceCredential),
        createdAt: sql`clock_timestamp()`,
        credentialExpiresAt: sql`clock_timestamp() + interval '90 days'`,
      })
      const [consumed] = await tx
        .update(workerEnrollment)
        .set({
          consumedAt: sql`statement_timestamp()`,
          redeemedWorkerId: workerId,
        })
        .where(
          and(
            enrollmentScope,
            isNull(workerEnrollment.consumedAt),
            isNull(workerEnrollment.revokedAt),
            gt(workerEnrollment.expiresAt, sql`statement_timestamp()`)
          )
        )
        .returning({ id: workerEnrollment.id })
      if (!consumed) throw new OrchestrationError('unauthorized', 'Worker authentication failed')
      await recordUseCaseAuditTx(
        tx,
        {
          operation: workerDeviceOperations.redeem,
          workspaceId: scope.id,
          principal,
          request,
        },
        {
          action: AuditAction.WORKER_ENROLLED,
          resourceType: AuditResourceType.WORKER,
          resourceId: workerId,
          metadata: { enrollmentId: consumed.id },
        }
      )
      return { version: WORKER_PROTOCOL_VERSION, workerId, workspaceId: scope.id, deviceCredential }
    })
  },
}

/** Reads only the live device's identity; a saved admission principal is not lasting authority. */
export const getWorkerIdentity: OperationUseCase<
  typeof workerDeviceOperations.identity,
  Record<string, never>,
  IdentityResult
> = {
  operation: workerDeviceOperations.identity,
  async execute({ principal }) {
    assertOperationPrincipal(principal, workerDeviceOperations.identity)
    const [row] = await db
      .select({ workerId: worker.id, workspaceId: worker.workspaceId })
      .from(worker)
      .innerJoin(workspace, eq(workspace.id, worker.workspaceId))
      .where(
        and(
          eq(worker.id, principal.workerId),
          eq(worker.workspaceId, principal.workspaceId),
          eq(worker.credentialHash, principal.credentialHash),
          isNull(worker.revokedAt),
          gt(worker.credentialExpiresAt, sql`clock_timestamp()`),
          isNull(workspace.archivedAt),
          isNull(workspace.retiredAt)
        )
      )
      .limit(1)
    if (!row) throw new OrchestrationError('unauthorized', 'Worker authentication failed')
    return { version: WORKER_PROTOCOL_VERSION, ...row }
  },
}

/** Revokes only the canonical workspace's device; retries preserve its first timestamp and audit. */
export const revokeWorkerDevice = defineAuthorizedWorkspaceUseCase({
  operation: workerDeviceOperations.revoke,
  resolveContext: ({ input }: { input: { workspaceId: string; workerId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: { allowRetired: true },
  async execute({ principal, input, context, request }) {
    return db.transaction(async (tx) => {
      const current = await authorizeWorkerAdministration(
        tx,
        principal,
        workerDeviceOperations.revoke,
        context,
        { allowRetired: true }
      )
      const scope = and(eq(worker.id, input.workerId), eq(worker.workspaceId, current.workspaceId))
      const [device] = await tx
        .select({ id: worker.id, revokedAt: worker.revokedAt })
        .from(worker)
        .where(scope)
        .for('update')
        .limit(1)
      if (!device) throw new OrchestrationError('not_found', 'Worker not found')
      if (device.revokedAt)
        return { workerId: device.id, revokedAt: device.revokedAt.toISOString() }
      const [revoked] = await tx
        .update(worker)
        .set({
          revokedAt: sql`greatest(clock_timestamp(), ${worker.createdAt})`,
        })
        .where(scope)
        .returning({ revokedAt: worker.revokedAt })
      if (!revoked?.revokedAt) throw new OrchestrationError('internal', 'Worker revocation failed')
      const revokedAt = revoked.revokedAt.toISOString()
      await recordUseCaseAuditTx(
        tx,
        {
          operation: workerDeviceOperations.revoke,
          workspaceId: current.workspaceId,
          principal,
          request,
        },
        {
          action: AuditAction.WORKER_REVOKED,
          resourceType: AuditResourceType.WORKER,
          resourceId: device.id,
          metadata: { revokedAt },
        }
      )
      return { workerId: device.id, revokedAt }
    })
  },
})
