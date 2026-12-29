import type { WorkerDevicePrincipal, WorkerEnrollmentPrincipal } from '@sim/auth/principal'
import { NextRequest } from 'next/server'
import { internalRateLimits } from '@/lib/api/server/routes'
import {
  type InternalAuthPolicy,
  InternalUnauthenticatedError,
} from '@/lib/api/server/routes/internal-json-route'
import { parseJsonBody } from '@/lib/api/server/validation'
import { enforceIpRateLimit } from '@/lib/core/rate-limiter'
import { HttpError } from '@/lib/core/utils/http-error'
import {
  authenticateWorkerDevice,
  authenticateWorkerEnrollment,
  WorkerAuthenticationError,
} from '@/lib/workers/auth'

class WorkerAdmissionRateLimitError extends HttpError {
  readonly statusCode = 429
  constructor() {
    super('Rate limit exceeded')
  }
}

/** Cancels both tee branches when bounded admission stops, including on Bun's native streams. */
function enrollmentAdmissionRequest(request: NextRequest): NextRequest {
  const cloned = request.clone()
  const init = {
    method: cloned.method,
    headers: cloned.headers,
    signal: request.signal,
  }
  const reader = cloned.body?.getReader()
  if (!reader) return new NextRequest(cloned.url, init)
  let released = false
  const releaseReader = () => {
    if (released) return
    released = true
    reader.releaseLock()
  }
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const chunk = await reader.read()
        if (chunk.done) {
          releaseReader()
          controller.close()
        } else {
          controller.enqueue(chunk.value)
        }
      } catch (error) {
        releaseReader()
        controller.error(error)
      }
    },
    async cancel(reason) {
      await Promise.allSettled([reader.cancel(reason), request.body?.cancel(reason)])
      releaseReader()
    },
  })
  return new NextRequest(cloned.url, { ...init, body })
}

/** Body-credential admission is bounded before authentication; the builder parses the original. */
export const workerEnrollmentAuth: InternalAuthPolicy<WorkerEnrollmentPrincipal> = {
  async authenticate(request) {
    const limited = await enforceIpRateLimit('workers.join.admission', request, undefined, {
      failClosed: true,
    })
    if (limited) throw new WorkerAdmissionRateLimitError()
    const admission = enrollmentAdmissionRequest(request)
    const parsed = await parseJsonBody(admission, 'response', 4096, false, request.signal)
    const body = parsed.success ? parsed.data : null
    if (
      !body ||
      typeof body !== 'object' ||
      !('enrollmentCode' in body) ||
      typeof body.enrollmentCode !== 'string'
    ) {
      await admission.body?.cancel().catch(() => {})
      throw new InternalUnauthenticatedError('Worker authentication failed')
    }
    try {
      return await authenticateWorkerEnrollment(body.enrollmentCode)
    } catch (error) {
      if (!(error instanceof WorkerAuthenticationError)) throw error
      throw new InternalUnauthenticatedError(error.message)
    }
  },
}

/** Each device has its own per-minute bucket after IP admission. */
export function workerDeviceRateLimit(
  bucketName: string,
  maxTokens: number,
  refillRate = maxTokens
) {
  return internalRateLimits.principal({
    bucketName,
    failClosed: true,
    subject: (principal) => {
      if (principal.kind !== 'worker_device') throw new Error('Device principal required')
      return principal.workerId
    },
    config: { maxTokens, refillRate, refillIntervalMs: 60_000 },
  })
}

/** A device bearer is never interpreted as an API key, session, or executor delegation. */
export const workerDeviceAuth: InternalAuthPolicy<WorkerDevicePrincipal> = {
  async authenticate(request) {
    const limited = await enforceIpRateLimit(
      'workers.device.admission',
      request,
      { maxTokens: 120, refillRate: 60, refillIntervalMs: 60_000 },
      { failClosed: true }
    )
    if (limited) throw new WorkerAdmissionRateLimitError()
    const authorization = request.headers.get('authorization')
    if (!authorization?.startsWith('Bearer ') || request.headers.has('x-api-key')) {
      throw new InternalUnauthenticatedError('Worker authentication failed')
    }
    try {
      return await authenticateWorkerDevice(authorization.slice(7))
    } catch (error) {
      if (!(error instanceof WorkerAuthenticationError)) throw error
      throw new InternalUnauthenticatedError(error.message)
    }
  },
}
