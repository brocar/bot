import { parseAsString } from 'nuqs/server'

export const workerCursorParam = {
  key: 'worker-cursor',
  parser: parseAsString.withDefault('').withOptions({ history: 'replace', clearOnDefault: true }),
}
