import assert from 'node:assert/strict'
import { type FileHandle, open, realpath } from 'node:fs/promises'
import { basename, dirname, resolve, sep } from 'node:path'

/**
 * Opens a new private JSON report beneath a caller-approved canonical root.
 * Parents must already exist; the most-specific root controls nested scopes.
 * This validates paths in a caller-controlled tree, not against concurrent directory replacement.
 */
export async function openProbeReport({
  path,
  approvedRoots,
  reservedNames = [],
}: {
  path: string
  approvedRoots: readonly string[]
  reservedNames?: readonly string[]
}): Promise<FileHandle> {
  const reportPath = resolve(path)
  const root = approvedRoots
    .map((candidate) => resolve(candidate))
    .filter((candidate) => reportPath.startsWith(`${candidate}${sep}`))
    .sort((left, right) => right.length - left.length)[0]
  assert(root, 'Report must be under a caller-approved root')
  assert(reportPath.endsWith('.json'), 'Report must be JSON')
  assert(!reservedNames.includes(basename(reportPath)), 'Reserved report filename')
  assert.equal(await realpath(root), root, 'Report root cannot contain symlinks')
  const parent = await realpath(dirname(reportPath))
  assert(parent === root || parent.startsWith(`${root}${sep}`), 'Report parent escapes its root')
  return open(reportPath, 'wx', 0o600)
}
