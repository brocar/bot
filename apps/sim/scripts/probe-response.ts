import assert from 'node:assert/strict'
import { isRecordLike } from '@sim/utils/object'

/** Require a JSON object without including potentially sensitive response data in errors. */
export function record(value: unknown): Record<string, unknown> {
  assert(isRecordLike(value), 'Expected a JSON object')
  return value
}
