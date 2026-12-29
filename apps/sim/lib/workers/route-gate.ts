import type { Principal } from '@sim/auth/principal'
import type { InternalAuthPolicy } from '@/lib/api/server/routes'
import { isWorkersEnabled } from '@/lib/core/config/env-flags'
import { HttpError } from '@/lib/core/utils/http-error'

class WorkersUnavailableError extends HttpError {
  readonly statusCode = 404

  constructor() {
    super('Worker functionality is unavailable')
  }
}

/** Refuses disabled worker operations before session/device authentication or admission. */
export function workerFeatureAuth<P extends Principal>(
  auth: InternalAuthPolicy<P>
): InternalAuthPolicy<P> {
  return {
    async authenticate(request, params) {
      if (!isWorkersEnabled) throw new WorkersUnavailableError()
      return auth.authenticate(request, params)
    },
  }
}
