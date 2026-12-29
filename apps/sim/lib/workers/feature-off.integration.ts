import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { describe, expect, it, vi } from 'vitest'
import { getRedisClient } from '@/lib/core/config/redis'
import { POST as heartbeat } from '@/app/api/workers/heartbeat/route'
import { POST as join } from '@/app/api/workers/join/route'
import { GET as identity } from '@/app/api/workers/me/route'
import { DELETE as revokeDevice } from '@/app/api/workspaces/[id]/workers/[workerId]/route'
import { DELETE as revokeEnrollment } from '@/app/api/workspaces/[id]/workers/enrollments/[enrollmentId]/route'
import { POST as issueEnrollment } from '@/app/api/workspaces/[id]/workers/enrollments/route'
import { GET as list } from '@/app/api/workspaces/[id]/workers/route'

vi.mock('@/lib/auth', () => authMock)

const routes = [
  { name: 'join', method: 'POST', handler: join },
  { name: 'identity', method: 'GET', handler: identity },
  { name: 'identity HEAD', method: 'HEAD', handler: identity },
  { name: 'heartbeat', method: 'POST', handler: heartbeat },
  { name: 'enrollment issue', method: 'POST', handler: issueEnrollment },
  { name: 'enrollment revoke', method: 'DELETE', handler: revokeEnrollment },
  { name: 'device revoke', method: 'DELETE', handler: revokeDevice },
  { name: 'inventory', method: 'GET', handler: list },
  { name: 'inventory HEAD', method: 'HEAD', handler: list },
]

describe('worker routes without deployment opt-in', () => {
  it.each(routes)(
    'hides $name before credential resolution, body parsing or Redis admission',
    async ({ method, handler }) => {
      authMockFns.mockGetSession.mockRejectedValue(
        new Error('Disabled routes must not resolve sessions')
      )
      const redis = getRedisClient()
      const keysBefore = await redis.dbsize()
      const response = await handler(
        createMockRequest({
          method,
          url: '/api/workers/disabled-fixture',
          headers: {
            authorization: 'Bearer deliberately-invalid-device',
            'x-forwarded-for': '127.0.0.7',
            ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
          },
          ...(method === 'POST' ? { rawBody: '{invalid-json' } : {}),
        }),
        createRouteContext({
          id: 'missing-workspace',
          workerId: 'missing-worker',
          enrollmentId: 'missing-enrollment',
        })
      )

      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: 'Worker functionality is unavailable' })
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(await redis.dbsize()).toBe(keysBefore)
    }
  )
})
