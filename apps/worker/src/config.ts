import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { workerDirectoryNamesSchema } from '@sim/worker-protocol'
import { z } from 'zod'

const MAX_CONFIG_BYTES = 64 * 1024
const configSchema = z.strictObject({
  directories: z
    .array(
      z.strictObject({
        name: z.string(),
        path: z
          .string()
          .max(4096)
          .refine((path) => isAbsolute(path) && !path.includes('\0')),
      })
    )
    .default([]),
})

/** Only names cross the presence protocol; resolution always uses the local configuration. */
export async function readWorkerDirectories(path: string) {
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size > MAX_CONFIG_BYTES) throw new Error('invalid_worker_config')
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead !== info.size) throw new Error('invalid_worker_config')
    const { directories } = configSchema.parse(JSON.parse(buffer.toString('utf8', 0, bytesRead)))
    workerDirectoryNamesSchema.parse(directories.map(({ name }) => name))
    return directories
  } finally {
    await file.close()
  }
}
