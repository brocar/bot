import type { WorkerDevicePrincipal, WorkerEnrollmentPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { worker, workerEnrollment, workspace } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'

/** Invalid worker credentials have one safe diagnostic, regardless of lifecycle state. */
export class WorkerAuthenticationError extends Error {
  constructor() {
    super('Worker authentication failed')
    this.name = 'WorkerAuthenticationError'
  }
}

/** Admission only: redemption rechecks this evidence under the enrollment lock. */
export async function authenticateWorkerEnrollment(
  code: string
): Promise<WorkerEnrollmentPrincipal> {
  if (!/^swe_[A-Za-z0-9_-]{43}$/.test(code)) throw new WorkerAuthenticationError()
  const codeHash = sha256Hex(code)
  const [row] = await db
    .select({ enrollmentId: workerEnrollment.id, workspaceId: workerEnrollment.workspaceId })
    .from(workerEnrollment)
    .innerJoin(workspace, eq(workspace.id, workerEnrollment.workspaceId))
    .where(
      and(
        eq(workerEnrollment.codeHash, codeHash),
        isNull(workerEnrollment.revokedAt),
        isNull(workerEnrollment.consumedAt),
        gt(workerEnrollment.expiresAt, sql`clock_timestamp()`),
        isNull(workspace.archivedAt),
        isNull(workspace.retiredAt)
      )
    )
    .limit(1)
  if (!row) throw new WorkerAuthenticationError()
  return { kind: 'worker_enrollment', ...row, codeHash }
}

/** Always checks durable state; no positive credential cache or human-credential fallback. */
export async function authenticateWorkerDevice(credential: string): Promise<WorkerDevicePrincipal> {
  if (!/^swd_[A-Za-z0-9_-]{43}$/.test(credential)) throw new WorkerAuthenticationError()
  const credentialHash = sha256Hex(credential)
  const [row] = await db
    .select({ workerId: worker.id, workspaceId: worker.workspaceId })
    .from(worker)
    .innerJoin(workspace, eq(workspace.id, worker.workspaceId))
    .where(
      and(
        eq(worker.credentialHash, credentialHash),
        isNull(worker.revokedAt),
        gt(worker.credentialExpiresAt, sql`clock_timestamp()`),
        isNull(workspace.archivedAt),
        isNull(workspace.retiredAt)
      )
    )
    .limit(1)
  if (!row) throw new WorkerAuthenticationError()
  return { kind: 'worker_device', ...row, credentialHash }
}
