import { AsyncLocalStorage } from 'node:async_hooks'
import { z } from 'zod'
import { env } from '@/lib/core/config/env'
import { isWorkersEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'

interface WorkerPlacement {
  workspaceId: string
  workerId: string
  workerDirectory?: string
}

export interface WorkerTarget extends WorkerPlacement {
  userId: string
}

/** A published workflow binds placement to its validated delegation, not a billing user. */
export interface WorkflowWorkerTarget extends WorkerPlacement {
  workflowId: string
}

const targets = new AsyncLocalStorage<WorkerTarget | WorkflowWorkerTarget>()

/** Carries the trusted caller's choice through in-process tool dispatch, never model arguments. */
export function withWorkerTarget<T>(target: WorkerTarget | WorkflowWorkerTarget, run: () => T): T {
  return targets.run(target, run)
}

/** No selection preserves the deployment's normal sandbox and isolated-vm paths. */
export function currentWorkerTarget() {
  return targets.getStore()
}

const gatewaySchema = z.strictObject({
  origin: z.url(),
  token: z.string().regex(/^[A-Za-z0-9_-]{32,256}$/),
})

/** Only deployment operators may bind a worker identity to a trusted code execution endpoint. */
export function workerGateway(workerId: string) {
  const unavailable = new OrchestrationError('conflict', 'Worker execution is unavailable')
  if (!isWorkersEnabled || !env.WORKER_GATEWAYS) throw unavailable
  let gateways: unknown
  try {
    gateways = JSON.parse(env.WORKER_GATEWAYS)
  } catch {
    throw unavailable
  }
  const parsed = z.record(z.string(), gatewaySchema).safeParse(gateways)
  const config = parsed.success && Object.hasOwn(parsed.data, workerId) && parsed.data[workerId]
  if (!config) throw unavailable
  const url = new URL(config.origin)
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    throw unavailable
  return { origin: url.origin, token: config.token }
}
