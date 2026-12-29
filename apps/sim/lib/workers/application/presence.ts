import { db } from '@sim/db'
import { worker } from '@sim/db/schema'
import { WORKER_PROTOCOL_VERSION, workerMessageSchemas } from '@sim/worker-protocol'
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import type { z } from 'zod'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application/authorized-workspace-use-case'
import { assertOperationPrincipal, type OperationUseCase } from '@/lib/core/application/operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { lockWorkerDeviceIdentity } from '@/lib/workers/application/device-context'
import { workerDeviceOperations } from '@/lib/workers/application/operations'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

type HeartbeatInput = z.infer<(typeof workerMessageSchemas)['heartbeat-request']>
type HeartbeatResult = z.infer<(typeof workerMessageSchemas)['heartbeat-response']>

/** Rechecks live scope and credential under workspace → device locks, including after lock waits. */
export const heartbeatWorker: OperationUseCase<
  typeof workerDeviceOperations.heartbeat,
  HeartbeatInput,
  HeartbeatResult
> = {
  operation: workerDeviceOperations.heartbeat,
  async execute({ principal, input }) {
    assertOperationPrincipal(principal, workerDeviceOperations.heartbeat)
    const parsed = workerMessageSchemas['heartbeat-request'].safeParse(input)
    if (!parsed.success) throw new OrchestrationError('validation', 'Invalid worker heartbeat')
    return db.transaction(async (tx) => {
      const scope = await lockWorkerDeviceIdentity(tx, principal)
      const identity = and(
        eq(worker.id, principal.workerId),
        eq(worker.workspaceId, scope.workspaceId),
        eq(worker.credentialHash, principal.credentialHash)
      )
      const [receipt] = await tx
        .update(worker)
        .set({
          lastSeenAt: sql`greatest(clock_timestamp(), ${worker.lastSeenAt})`,
          capabilities: parsed.data.capabilities,
          directories: parsed.data.directories ?? [],
        })
        .where(
          and(
            identity,
            isNull(worker.revokedAt),
            gt(worker.credentialExpiresAt, sql`clock_timestamp()`)
          )
        )
        .returning({ workerId: worker.id, lastSeenAt: worker.lastSeenAt })
      if (!receipt?.lastSeenAt)
        throw new OrchestrationError('unauthorized', 'Worker authentication failed')
      return {
        version: WORKER_PROTOCOL_VERSION,
        workerId: receipt.workerId,
        lastSeenAt: receipt.lastSeenAt.toISOString(),
        heartbeatIntervalSeconds: 30,
        staleAfterSeconds: 90,
      }
    })
  },
}

/** Computes liveness at read time, so missed heartbeats need no sweeper or mutable status flag. */
export const listWorkspaceWorkers = defineAuthorizedWorkspaceUseCase({
  operation: workerDeviceOperations.list,
  resolveContext: ({ input }: { input: { workspaceId: string; limit: number; cursor?: string } }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  async execute({ input, context }) {
    if (!Number.isInteger(input.limit) || input.limit < 1 || input.limit > 100) {
      throw new OrchestrationError('validation', 'Worker list limit must be between 1 and 100')
    }
    const rows = await db
      .select({
        workerId: worker.id,
        name: worker.name,
        platform: worker.platform,
        capabilities: worker.capabilities,
        directories: worker.directories,
        lastSeenAt: worker.lastSeenAt,
        status: sql<'never_seen' | 'online' | 'stale' | 'revoked' | 'expired'>`CASE
        WHEN ${worker.revokedAt} IS NOT NULL THEN 'revoked'
        WHEN ${worker.credentialExpiresAt} <= statement_timestamp() THEN 'expired'
        WHEN ${worker.lastSeenAt} IS NULL THEN 'never_seen'
        WHEN ${worker.lastSeenAt} > statement_timestamp() - interval '90 seconds' THEN 'online'
        ELSE 'stale' END`,
      })
      .from(worker)
      .where(
        and(
          eq(worker.workspaceId, context.workspaceId),
          input.cursor ? gt(worker.id, input.cursor) : undefined
        )
      )
      .orderBy(asc(worker.id))
      .limit(input.limit + 1)
    const hasMore = rows.length > input.limit
    const visible = rows.slice(0, input.limit)
    return {
      workers: visible.map((row) => ({
        ...row,
        lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
      })),
      hasMore,
      nextCursor: hasMore ? (visible.at(-1)?.workerId ?? null) : null,
    }
  },
})
