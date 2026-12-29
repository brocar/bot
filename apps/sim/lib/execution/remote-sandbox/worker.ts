import { SANDBOX_AGENT_MAX_TIMEOUT_MS } from '@sim/sandbox-agent-protocol'
import { sha256Hex } from '@sim/security/hash'
import { z } from 'zod'
import {
  SandboxAgentClient,
  SandboxAgentRequestError,
} from '@/lib/execution/remote-sandbox/agent/client'
import { createAgentSandboxHandle } from '@/lib/execution/remote-sandbox/agent/handle'
import type { CreateSandboxOptions, SandboxProvider } from '@/lib/execution/remote-sandbox/types'
import { assertWorkerAvailable } from '@/lib/workers/application/target'
import { currentWorkerTarget, workerGateway } from '@/lib/workers/target'

const receiptSchema = z.strictObject({
  id: z.uuid(),
  expiresAtMs: z.number().int().positive(),
  scratch: z.string().startsWith('/'),
})

function lifetime(ms: number) {
  return Math.min(Math.ceil(ms), SANDBOX_AGENT_MAX_TIMEOUT_MS)
}

/** A durable receipt must continue to identify the original gateway after a restart. */
function connection(sandboxId: string) {
  const [workerId, id] = z.tuple([z.uuid(), z.uuid()]).parse(sandboxId.split(':'))
  const { origin, token } = workerGateway(workerId)
  const route = `/sandboxes/${id}`
  return {
    baseUrl: origin + route,
    token,
    async kill(signal?: AbortSignal) {
      const response = await new SandboxAgentClient(origin, token).request(route, {
        method: 'DELETE',
        signal,
        retry: true,
      })
      await response.body?.cancel()
    },
  }
}

async function acquire(options: CreateSandboxOptions, lookup: boolean) {
  const target = currentWorkerTarget()
  if (!target || options.imageRef) throw new Error('Invalid worker sandbox configuration')
  const { workerId, workspaceId, workerDirectory } = target
  await assertWorkerAvailable(target)
  const { origin, token } = workerGateway(workerId)
  const session = options.sessionKey
    ? sha256Hex(JSON.stringify([workspaceId, workerId, workerDirectory, options.sessionKey]))
    : undefined
  options.onProviderRequestStarted?.(Date.now())
  const receipt = receiptSchema.parse(
    await new SandboxAgentClient(origin, token).requestJson('/sandboxes', {
      method: 'POST',
      json: {
        workerId,
        directory: workerDirectory,
        session,
        lifetimeMs: lifetime(options.lifetimeMs ?? 300_000),
        ...(lookup ? { lookup } : {}),
      },
      maxBytes: 1024,
    })
  )
  const sandboxId = `${workerId}:${receipt.id}`
  return createAgentSandboxHandle({
    ...connection(sandboxId),
    sandboxId,
    workerScratch: receipt.scratch,
    expiresAtMs: receipt.expiresAtMs,
    language: options.language,
    sessionKey: options.sessionKey,
  })
}

/** Worker placement changes only sandbox acquisition. Files, commands and cancellation use the Sim agent protocol. */
export const workerProvider: SandboxProvider = {
  id: 'worker',
  dependencyStrategy: 'runtime',
  resolveLifetimeMs: lifetime,
  async create(kind, options = {}) {
    if (kind !== 'mothership' && kind !== 'code' && kind !== 'shell')
      throw new Error('Unsupported worker sandbox kind')
    return acquire(options, false)
  },
  async findSessionSandbox(sessionKey, options) {
    try {
      return await acquire({ ...options, sessionKey }, true)
    } catch (error) {
      if (
        error instanceof SandboxAgentRequestError &&
        error.status === 404 &&
        error.code === 'not_found'
      )
        return null
      throw error
    }
  },
  async stopSessionProcess(process, signal) {
    const { baseUrl, token } = connection(process.sandboxId)
    if (!(await new SandboxAgentClient(baseUrl, token).stopProcess(process.id, 0, signal)))
      throw new Error('Worker process stop was not confirmed')
  },
  terminateSessionSandbox: ({ sandboxId }, signal) => connection(sandboxId).kill(signal),
}
