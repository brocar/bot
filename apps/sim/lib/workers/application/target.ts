import { db } from '@sim/db'
import { worker } from '@sim/db/schema'
import { and, eq, gt, isNull, sql } from 'drizzle-orm'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application/authorized-workspace-use-case'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { workerGateway, type WorkerTarget } from '@/lib/workers/target'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

/** Called inside an authorized workspace operation, including on each Function invocation. */
export async function assertWorkerAvailable({
  workspaceId,
  workerId,
  workerDirectory,
}: Pick<WorkerTarget, 'workspaceId' | 'workerId' | 'workerDirectory'>) {
  workerGateway(workerId)
  const [live] = await db
    .select({ directories: worker.directories })
    .from(worker)
    .where(
      and(
        eq(worker.workspaceId, workspaceId),
        eq(worker.id, workerId),
        isNull(worker.revokedAt),
        gt(worker.credentialExpiresAt, sql`statement_timestamp()`),
        gt(worker.lastSeenAt, sql`statement_timestamp() - interval '90 seconds'`),
        sql`${worker.capabilities} @> '["sandbox"]'::jsonb`
      )
    )
    .limit(1)
  if (!live) throw new OrchestrationError('conflict', 'Worker execution is unavailable')
  if (workerDirectory !== undefined && !live.directories.includes(workerDirectory)) {
    throw new OrchestrationError('conflict', 'Worker directory is unavailable')
  }
}

const selectWorker = defineAuthorizedWorkspaceUseCase({
  // permission-group-exempt: target selection does not authorize tool execution or integrations
  // audit-exempt: preflight only reads device availability; admission and the tool own their effects
  operation: defineWorkspaceOperation({
    id: 'workers.select',
    minimumRole: 'write',
    workspaceApiKey: 'deny',
    principalKinds: ['session'],
    capability: 'none',
  }),
  resolveContext: ({ input }: { input: WorkerTarget }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  authorizationOptions: {},
  execute: ({ context, input }) =>
    assertWorkerAvailable({ ...input, workspaceId: context.workspaceId }),
})

/** Reject a stale, untrusted or inaccessible target before committing a Chat turn. */
export function requireWorkerTarget({ sessionId, ...input }: WorkerTarget & { sessionId: string }) {
  return selectWorker.execute({
    principal: { kind: 'session', userId: input.userId, sessionId },
    input,
  })
}
