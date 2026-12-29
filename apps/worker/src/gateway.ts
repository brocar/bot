import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import {
  healthzResponseSchema,
  lifetimeResponseSchema,
  SANDBOX_AGENT_MAX_TIMEOUT_MS,
  SANDBOX_AGENT_ROUTES,
  type SandboxAgentErrorCode,
} from '@sim/sandbox-agent-protocol'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { workerDirectoryNameSchema } from '@sim/worker-protocol'
import { startSession } from '#worker/session'

const MAX_SANDBOXES = 8
const MAX_REQUESTS = 64
const MAX_SESSION_REQUESTS = 16
const MAX_JSON_BYTES = 8_192
const READY_TIMEOUT_MS = 30_000
const INTERNAL_TIMEOUT_MS = 3_000
const HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'host',
]

interface Sandbox {
  id: string
  session?: string
  token: string
  directory?: string
  agent: ReturnType<typeof startSession>
  controller: AbortController
  live: boolean
  requests: number
  disposing?: Promise<void>
}

class GatewayError extends Error {
  constructor(
    readonly status: number,
    readonly code: SandboxAgentErrorCode,
    message: string
  ) {
    super(message)
  }
}

function errorResponse(error: GatewayError): Response {
  return Response.json(
    { error: { code: error.code, message: error.message } },
    {
      status: error.status,
      ...(error.status === 401 ? { headers: { 'WWW-Authenticate': 'Bearer' } } : {}),
    }
  )
}

async function readJson(body: ReadableStream<Uint8Array> | null, signal: AbortSignal) {
  const reader = body?.getReader()
  if (!reader) throw new GatewayError(400, 'invalid_request', 'A JSON body is required')
  const chunks: Uint8Array[] = []
  let size = 0
  const abort = () => void reader.cancel().catch(() => undefined)
  signal.addEventListener('abort', abort, { once: true })
  try {
    signal.throwIfAborted()
    while (true) {
      const { value, done } = await reader.read()
      signal.throwIfAborted()
      if (done) break
      size += value.byteLength
      if (size > MAX_JSON_BYTES) throw new GatewayError(413, 'too_large', 'JSON body is too large')
      chunks.push(value)
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
    } catch {
      throw new GatewayError(400, 'invalid_request', 'Body is not valid JSON')
    }
  } finally {
    signal.removeEventListener('abort', abort)
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function proxyHeaders(source: Headers): Headers {
  const headers = new Headers(source)
  for (const name of (source.get('connection') ?? '').split(',')) {
    if (name.trim()) headers.delete(name.trim())
  }
  for (const name of HOP_HEADERS) headers.delete(name)
  headers.delete('authorization')
  return headers
}

async function agentJson(sandbox: Sandbox, path: string, signal: AbortSignal, ttlMs?: number) {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(INTERNAL_TIMEOUT_MS)])
  const { socket } = sandbox.agent
  timeout.throwIfAborted()
  const response = await fetch(`http://localhost${path}`, {
    unix: socket,
    method: ttlMs === undefined ? 'GET' : 'POST',
    headers: {
      authorization: `Bearer ${sandbox.token}`,
      ...(ttlMs === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(ttlMs === undefined ? {} : { body: JSON.stringify({ ttlMs }) }),
    signal: timeout,
    redirect: 'manual',
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new GatewayError(503, 'overloaded', 'Sandbox agent is unavailable')
  }
  return readJson(response.body, timeout)
}

async function extend(sandbox: Sandbox, lifetimeMs: number, signal: AbortSignal): Promise<number> {
  const startedAtMs = Date.now()
  const result = lifetimeResponseSchema.parse(
    await agentJson(sandbox, SANDBOX_AGENT_ROUTES.lifetime, signal, lifetimeMs)
  )
  if (result.remainingMs <= 0) {
    throw new GatewayError(404, 'not_found', 'Sandbox lifetime has ended')
  }
  // The request's start is a conservative lower bound on when the agent renewed its lease.
  return startedAtMs + result.remainingMs
}

async function waitUntilReady(sandbox: Sandbox, signal: AbortSignal): Promise<void> {
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(READY_TIMEOUT_MS)])
  while (true) {
    timeout.throwIfAborted()
    try {
      healthzResponseSchema.parse(await agentJson(sandbox, SANDBOX_AGENT_ROUTES.healthz, timeout))
      return
    } catch {
      timeout.throwIfAborted()
      await Bun.sleep(100)
    }
  }
}

/** Native sessions run with the local user's permissions. Only a trusted Sim instance may connect. */
export async function startWorkerGateway(
  workerId: string,
  directories: readonly { name: string; path: string }[]
): Promise<() => Promise<void>> {
  if (process.getuid?.() === 0) throw new Error('worker_requires_unprivileged_account')
  const token = process.env.SIM_WORKER_TOKEN ?? ''
  const port = Number(process.env.SIM_WORKER_PORT ?? '7878')
  if (!/^[A-Za-z0-9_-]{32,4096}$/.test(token)) throw new Error('invalid_worker_token')
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('invalid_worker_port')
  if (!workerId || workerId.length > 512) throw new Error('invalid_worker_id')
  const expectedAuthorization = createHash('sha256').update(`Bearer ${token}`).digest()
  const sandboxes = new Map<string, Sandbox>()
  const sessions = new Map<string, Sandbox>()
  const requests = new Set<AbortController>()
  let stopping = false
  let shutdown: Promise<void> | undefined

  function dispose(sandbox: Sandbox): Promise<void> {
    sandbox.controller.abort()
    sandbox.live = false
    sandbox.disposing ??= sandbox.agent
      .dispose()
      .then(() => {
        sandboxes.delete(sandbox.id)
        if (sandbox.session && sessions.get(sandbox.session) === sandbox) {
          sessions.delete(sandbox.session)
        }
      })
      .catch((error: unknown) => {
        sandbox.disposing = undefined
        throw error
      })
    return sandbox.disposing
  }

  async function createOrLookup(request: Request, signal: AbortSignal): Promise<Response> {
    const body = await readJson(
      request.body,
      AbortSignal.any([signal, AbortSignal.timeout(10_000)])
    )
    if (
      !isRecordLike(body) ||
      body.workerId !== workerId ||
      typeof body.lifetimeMs !== 'number' ||
      !Number.isSafeInteger(body.lifetimeMs) ||
      body.lifetimeMs <= 0 ||
      body.lifetimeMs > SANDBOX_AGENT_MAX_TIMEOUT_MS ||
      (body.session !== undefined &&
        (typeof body.session !== 'string' || !/^[0-9a-f]{64}$/.test(body.session))) ||
      (body.lookup !== undefined && typeof body.lookup !== 'boolean') ||
      (body.lookup === true && body.session === undefined)
    ) {
      throw new GatewayError(400, 'invalid_request', 'Invalid sandbox request')
    }
    signal.throwIfAborted()
    const directory = workerDirectoryNameSchema.optional().safeParse(body.directory)
    if (!directory.success) throw new GatewayError(400, 'invalid_request', 'Invalid directory name')
    const path = directories.find((entry) => entry.name === directory.data)?.path
    if (directory.data !== undefined && !path)
      throw new GatewayError(409, 'invalid_request', 'Directory unavailable')
    const session = typeof body.session === 'string' ? body.session : undefined
    const existing = session ? sessions.get(session) : undefined
    if (body.lookup === true) {
      if (!existing?.live) throw new GatewayError(404, 'not_found', 'No live sandbox for session')
      if (existing.directory !== directory.data)
        throw new GatewayError(409, 'invalid_request', 'Directory mismatch')
      const expiresAtMs = await extend(
        existing,
        body.lifetimeMs,
        AbortSignal.any([signal, existing.controller.signal])
      )
      return Response.json({ id: existing.id, expiresAtMs, scratch: existing.agent.scratch })
    }
    if (existing) throw new GatewayError(409, 'invalid_request', 'Session already has a sandbox')
    if (sandboxes.size >= MAX_SANDBOXES) {
      throw new GatewayError(503, 'overloaded', 'Sandbox capacity reached')
    }
    const id = generateId()
    const sessionToken = randomBytes(32).toString('base64url')
    const sandbox: Sandbox = {
      id,
      session,
      token: sessionToken,
      directory: directory.data,
      controller: new AbortController(),
      live: false,
      requests: 0,
      agent: startSession(sessionToken, Date.now() + body.lifetimeMs, path),
    }
    sandboxes.set(id, sandbox)
    if (session) sessions.set(session, sandbox)
    void sandbox.agent.exited.then(
      () => dispose(sandbox).catch(() => undefined),
      () => dispose(sandbox).catch(() => undefined)
    )
    try {
      const creationSignal = AbortSignal.any([signal, sandbox.controller.signal])
      await waitUntilReady(sandbox, creationSignal)
      const expiresAtMs = await extend(sandbox, body.lifetimeMs, creationSignal)
      creationSignal.throwIfAborted()
      sandbox.live = true
      return Response.json({ id, expiresAtMs, scratch: sandbox.agent.scratch })
    } catch (error) {
      await dispose(sandbox)
      throw error
    }
  }

  async function route(request: Request, signal: AbortSignal): Promise<Response> {
    const url = new URL(request.url)
    if (url.pathname === '/sandboxes' && request.method === 'POST') {
      return createOrLookup(request, signal)
    }
    const match = /^\/sandboxes\/([0-9a-f-]{36})(\/.*)?$/.exec(url.pathname)
    if (!match) throw new GatewayError(404, 'not_found', 'No such route')
    const sandbox = sandboxes.get(match[1])
    if (!match[2] && request.method === 'DELETE') {
      if (sandbox) await dispose(sandbox)
      return new Response(null, { status: 204 })
    }
    if (!match[2]) throw new GatewayError(405, 'method_not_allowed', 'Use DELETE')
    if (!sandbox?.live) throw new GatewayError(404, 'not_found', 'No live sandbox with this id')
    if (sandbox.requests >= MAX_SESSION_REQUESTS) {
      throw new GatewayError(503, 'overloaded', 'Too many requests to this sandbox')
    }
    sandbox.requests += 1
    let transferred = false
    try {
      const upstreamSignal = AbortSignal.any([signal, sandbox.controller.signal])
      const { socket } = sandbox.agent
      upstreamSignal.throwIfAborted()
      const headers = proxyHeaders(request.headers)
      headers.set('authorization', `Bearer ${sandbox.token}`)
      const response = await fetch(`http://localhost${match[2]}${url.search}`, {
        unix: socket,
        method: request.method,
        headers,
        body: request.body,
        signal: upstreamSignal,
        redirect: 'manual',
        decompress: false,
      })
      const result = streamingResponse(response, proxyHeaders(response.headers), () => {
        sandbox.requests -= 1
      })
      transferred = true
      return result
    } finally {
      if (!transferred) sandbox.requests -= 1
    }
  }

  const server = Bun.serve({
    hostname: '127.0.0.1',
    port,
    idleTimeout: 30,
    maxRequestBodySize: 16 * 1024 * 1024 * 1024,
    async fetch(request) {
      const authorization = createHash('sha256')
        .update(request.headers.get('authorization') ?? '')
        .digest()
      if (!timingSafeEqual(authorization, expectedAuthorization)) {
        return errorResponse(
          new GatewayError(401, 'unauthorized', 'A valid bearer token is required')
        )
      }
      if (stopping || requests.size >= MAX_REQUESTS) {
        return errorResponse(new GatewayError(503, 'overloaded', 'Gateway capacity reached'))
      }
      const controller = new AbortController()
      requests.add(controller)
      const signal = AbortSignal.any([request.signal, controller.signal])
      let transferred = false
      try {
        signal.throwIfAborted()
        const response = await route(request, signal)
        const result = streamingResponse(response, response.headers, () => {
          requests.delete(controller)
          controller.abort()
        })
        transferred = true
        return result
      } catch (error) {
        return errorResponse(
          error instanceof GatewayError
            ? error
            : new GatewayError(503, 'overloaded', 'Sandbox operation failed')
        )
      } finally {
        if (!transferred) {
          requests.delete(controller)
          controller.abort()
        }
      }
    },
  })
  const cleanup = setInterval(() => {
    for (const sandbox of sandboxes.values()) {
      if (sandbox.controller.signal.aborted) void dispose(sandbox).catch(() => undefined)
    }
  }, 5_000)
  cleanup.unref()
  return () => {
    shutdown ??= (async () => {
      stopping = true
      clearInterval(cleanup)
      for (const controller of requests) controller.abort()
      const results = await Promise.allSettled([
        server.stop(true),
        ...Array.from(sandboxes.values(), dispose),
      ])
      if (results.some((result) => result.status === 'rejected')) {
        shutdown = undefined
        throw new Error('worker_gateway_cleanup_failed')
      }
    })()
    return shutdown
  }
}

function streamingResponse(response: Response, headers: Headers, finish: () => void): Response {
  if (!response.body) {
    finish()
    return new Response(null, { status: response.status, headers })
  }
  const reader = response.body.getReader()
  let finished = false
  function release() {
    if (finished) return
    finished = true
    finish()
  }
  return new Response(
    new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { value, done } = await reader.read()
          if (done) {
            controller.close()
            reader.releaseLock()
            release()
          } else {
            controller.enqueue(value)
          }
        } catch (error) {
          controller.error(error)
          release()
        }
      },
      async cancel(reason) {
        try {
          await reader.cancel(reason)
        } finally {
          release()
        }
      },
    }),
    { status: response.status, headers }
  )
}
