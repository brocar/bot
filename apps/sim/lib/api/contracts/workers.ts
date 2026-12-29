import {
  workerCapabilitiesSchema,
  workerDirectoryNamesSchema,
  workerMessageSchemas,
} from '@sim/worker-protocol'
import { z } from 'zod'
import { workspaceIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

const workspaceParams = z.object({ id: workspaceIdSchema })
const enrollmentIdSchema = z.string().uuid()

/** Joins bind their workspace from the enrollment bearer, never a caller-selected tenant. */
export const joinWorkerContract = defineRouteContract({
  method: 'POST',
  path: '/api/workers/join',
  body: workerMessageSchemas['join-request'],
  response: { mode: 'json', status: 201, schema: workerMessageSchemas['join-response'] },
})

/** A device may inspect only its own identity, without gaining human or tool authority. */
export const workerIdentityContract = defineRouteContract({
  method: 'GET',
  path: '/api/workers/me',
  response: {
    mode: 'json',
    schema: workerMessageSchemas['join-response'].omit({ deviceCredential: true }),
  },
})

/** Heartbeats report support, not execution authority; identity is transport-bound. */
export const workerHeartbeatContract = defineRouteContract({
  method: 'POST',
  path: '/api/workers/heartbeat',
  body: workerMessageSchemas['heartbeat-request'],
  response: { mode: 'json', schema: workerMessageSchemas['heartbeat-response'] },
})

/** A bounded session-authorized inventory; UUID keyset order is stable across heartbeats. */
export const listWorkersContract = defineRouteContract({
  method: 'GET',
  path: '/api/workspaces/[id]/workers',
  params: workspaceParams,
  query: z
    .object({
      limit: z.coerce.number().int().min(1).max(100).default(50),
      cursor: z.string().uuid().optional(),
    })
    .strict(),
  response: {
    mode: 'json',
    schema: z.object({
      workers: z
        .array(
          z.object({
            workerId: z.string().uuid(),
            name: z.string().min(1).max(128),
            platform: z.enum(['linux', 'win32']),
            capabilities: workerCapabilitiesSchema,
            directories: workerDirectoryNamesSchema,
            lastSeenAt: z.string().datetime().nullable(),
            status: z.enum(['never_seen', 'online', 'stale', 'revoked', 'expired']),
          })
        )
        .max(100),
      hasMore: z.boolean(),
      nextCursor: z.string().uuid().nullable(),
    }),
  },
})

/** Device revocation is independent of invalidating an unused enrollment. */
export const revokeWorkerDeviceContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/workers/[workerId]',
  params: workspaceParams.extend({ workerId: z.string().uuid() }),
  response: {
    mode: 'json',
    schema: z.object({ workerId: z.string().uuid(), revokedAt: z.string().datetime() }),
  },
})

/** Enrollment secrets are generated server-side; callers cannot choose scope, issuer or expiry. */
export const issueWorkerEnrollmentContract = defineRouteContract({
  method: 'POST',
  path: '/api/workspaces/[id]/workers/enrollments',
  params: workspaceParams,
  body: z.object({}).strict(),
  response: {
    mode: 'json',
    status: 201,
    schema: z.object({
      enrollmentId: enrollmentIdSchema,
      code: z.string().regex(/^swe_[A-Za-z0-9_-]{43}$/),
      expiresAt: z.string().datetime(),
    }),
  },
})

/** Revocation addresses an enrollment record, never a bearer in a URL. */
export const revokeWorkerEnrollmentContract = defineRouteContract({
  method: 'DELETE',
  path: '/api/workspaces/[id]/workers/enrollments/[enrollmentId]',
  params: workspaceParams.extend({ enrollmentId: enrollmentIdSchema }),
  response: {
    mode: 'json',
    schema: z.object({
      enrollmentId: enrollmentIdSchema,
      revokedAt: z.string().datetime(),
    }),
  },
})
