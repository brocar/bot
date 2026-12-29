import { z } from 'zod'

/** Every v1 message, including JSON syntax, is at most 64 KiB of UTF-8. */
const WORKER_MAX_MESSAGE_BYTES = 64 * 1024
/** Unsupported protocol versions fail closed. */
export const WORKER_PROTOCOL_VERSION = 1

/** Advertised support only: these labels never grant execution or tool authority. */
export const workerCapabilitiesSchema = z.array(z.literal('sandbox')).max(1)

/** Stable local directory aliases, never filesystem paths. */
export const workerDirectoryNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)

/** Inventory advertises unique names only; directory paths stay on the worker. */
export const workerDirectoryNamesSchema = z
  .array(workerDirectoryNameSchema)
  .max(100)
  .refine((names) => new Set(names).size === names.length, 'Directory names must be unique')

const version = z.literal(WORKER_PROTOCOL_VERSION)
const id = z.uuid()
const secret = z
  .string()
  .min(32)
  .max(256)
  .regex(/^[A-Za-z0-9_-]+$/)

/** Redemption input only; the worker never supplies workspace or acting-user authority. */
const workerJoinRequestSchema = z.strictObject({
  version,
  enrollmentCode: secret,
  device: z.strictObject({
    name: z.string().trim().min(1).max(128),
    platform: z.enum(['linux', 'win32']),
    capabilities: workerCapabilitiesSchema,
  }),
})

/** The credential is returned once and must never be rendered in diagnostics. */
const workerJoinResponseSchema = z.strictObject({
  version,
  workerId: id,
  workspaceId: id,
  deviceCredential: secret,
})

/** Receipt time and cadence are server-owned; no tenant or device selector is accepted. */
const workerHeartbeatRequestSchema = z.strictObject({
  version,
  capabilities: workerCapabilitiesSchema,
  directories: workerDirectoryNamesSchema.optional(),
})

const workerHeartbeatResponseSchema = z.strictObject({
  version,
  workerId: id,
  lastSeenAt: z.iso.datetime(),
  heartbeatIntervalSeconds: z.literal(30),
  staleAfterSeconds: z.literal(90),
})

/** Closed enrollment and presence catalog shared by the platform and worker CLI. */
export const workerMessageSchemas = {
  'join-request': workerJoinRequestSchema,
  'join-response': workerJoinResponseSchema,
  'heartbeat-request': workerHeartbeatRequestSchema,
  'heartbeat-response': workerHeartbeatResponseSchema,
} as const

/** Safe diagnostic classification: never includes payloads or Zod issue values. */
class WorkerProtocolError extends Error {
  constructor(readonly code: 'too_large' | 'invalid_message') {
    super(code)
    this.name = 'WorkerProtocolError'
  }
}

/**
 * Bounds the byte stream before decoding or JSON materialization, rejecting invalid UTF-8.
 * Callers own transport deadlines. On failure the reader is cancelled and always released.
 */
export async function readWorkerMessage<T>(
  schema: z.ZodType<T>,
  body: ReadableStream<Uint8Array>
): Promise<T> {
  const reader = body.getReader()
  const buffer = new Uint8Array(WORKER_MAX_MESSAGE_BYTES)
  let length = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (value.byteLength > WORKER_MAX_MESSAGE_BYTES - length)
        throw new WorkerProtocolError('too_large')
      buffer.set(value, length)
      length += value.byteLength
    }
    let input: unknown
    try {
      input = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length))
      )
    } catch {
      throw new WorkerProtocolError('invalid_message')
    }
    const parsed = schema.safeParse(input)
    if (!parsed.success) throw new WorkerProtocolError('invalid_message')
    return parsed.data
  } catch (error) {
    await reader.cancel().catch(() => undefined)
    throw error
  } finally {
    reader.releaseLock()
  }
}
