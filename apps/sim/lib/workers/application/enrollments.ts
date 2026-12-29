import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { workerEnrollment } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { generateSecureToken } from '@sim/security/tokens'
import { generateId } from '@sim/utils/id'
import { and, eq, sql } from 'drizzle-orm'
import {
  defineAuthorizedWorkspaceUseCase,
  recordUseCaseAuditTx,
} from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { workerEnrollmentOperations } from '@/lib/workers/application/operations'
import { authorizeWorkerAdministration } from '@/lib/workers/application/workspace'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

interface EnrollmentScope {
  workspaceId: string
}

/** Issues a 256-bit, ten-minute join bearer; only its digest enters durable storage. */
export const issueWorkerEnrollment = defineAuthorizedWorkspaceUseCase({
  operation: workerEnrollmentOperations.issue,
  resolveContext: ({ input }: { input: EnrollmentScope }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  async execute({ principal, context, request }) {
    return db.transaction(async (tx) => {
      const current = await authorizeWorkerAdministration(
        tx,
        principal,
        workerEnrollmentOperations.issue,
        context
      )
      const code = `swe_${generateSecureToken(32)}`
      const [enrollment] = await tx
        .insert(workerEnrollment)
        .values({
          id: generateId(),
          workspaceId: current.workspaceId,
          issuedBy: principal.userId,
          codeHash: sha256Hex(code),
          createdAt: sql`statement_timestamp()`,
          expiresAt: sql`statement_timestamp() + interval '10 minutes'`,
        })
        .returning({ id: workerEnrollment.id, expiresAt: workerEnrollment.expiresAt })
      if (!enrollment) throw new OrchestrationError('internal', 'Enrollment issuance failed')
      const expiresAt = enrollment.expiresAt.toISOString()
      await recordUseCaseAuditTx(
        tx,
        {
          operation: workerEnrollmentOperations.issue,
          workspaceId: current.workspaceId,
          principal,
          request,
        },
        {
          action: AuditAction.WORKER_ENROLLMENT_ISSUED,
          resourceType: AuditResourceType.WORKER_ENROLLMENT,
          resourceId: enrollment.id,
          metadata: { expiresAt },
        }
      )
      return { enrollmentId: enrollment.id, code, expiresAt }
    })
  },
})

/** Invalidates an unused enrollment atomically with its audit; retries preserve its first timestamp. */
export const revokeWorkerEnrollment = defineAuthorizedWorkspaceUseCase({
  operation: workerEnrollmentOperations.revoke,
  resolveContext: ({ input }: { input: EnrollmentScope & { enrollmentId: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: { allowRetired: true },
  async execute({ principal, input, context, request }) {
    return db.transaction(async (tx) => {
      const current = await authorizeWorkerAdministration(
        tx,
        principal,
        workerEnrollmentOperations.revoke,
        context,
        { allowRetired: true }
      )
      const scope = and(
        eq(workerEnrollment.id, input.enrollmentId),
        eq(workerEnrollment.workspaceId, current.workspaceId)
      )
      const [enrollment] = await tx
        .select({
          id: workerEnrollment.id,
          revokedAt: workerEnrollment.revokedAt,
          consumedAt: workerEnrollment.consumedAt,
        })
        .from(workerEnrollment)
        .where(scope)
        .for('update')
        .limit(1)
      if (!enrollment) throw new OrchestrationError('not_found', 'Enrollment not found')
      if (enrollment.consumedAt) {
        throw new OrchestrationError(
          'conflict',
          'Enrollment already redeemed; revoke the device instead'
        )
      }
      if (enrollment.revokedAt) {
        return { enrollmentId: enrollment.id, revokedAt: enrollment.revokedAt.toISOString() }
      }
      const [revoked] = await tx
        .update(workerEnrollment)
        .set({ revokedAt: sql`greatest(clock_timestamp(), ${workerEnrollment.createdAt})` })
        .where(scope)
        .returning({ revokedAt: workerEnrollment.revokedAt })
      if (!revoked?.revokedAt)
        throw new OrchestrationError('internal', 'Enrollment revocation failed')
      const revokedAt = revoked.revokedAt.toISOString()
      await recordUseCaseAuditTx(
        tx,
        {
          operation: workerEnrollmentOperations.revoke,
          workspaceId: current.workspaceId,
          principal,
          request,
        },
        {
          action: AuditAction.WORKER_ENROLLMENT_REVOKED,
          resourceType: AuditResourceType.WORKER_ENROLLMENT,
          resourceId: enrollment.id,
          metadata: { revokedAt },
        }
      )
      return { enrollmentId: enrollment.id, revokedAt }
    })
  },
})
