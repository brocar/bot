import { spawnSync } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { stderr, stdin } from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import {
  readWorkerMessage,
  WORKER_PROTOCOL_VERSION,
  workerMessageSchemas,
} from '@sim/worker-protocol'
import { createWorkerShutdown, reportWorkerError, writeWorkerOutput } from '#worker/cli'
import { readWorkerDirectories } from '#worker/config'
import { startWorkerGateway } from '#worker/gateway'

class CliError extends Error {}

function refuse(code: string): never {
  throw new CliError(code)
}

function platformOrigin(input: string): string {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return refuse('invalid_platform_url')
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/' ||
    (url.protocol !== 'https:' &&
      !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
  )
    refuse('https_required_except_loopback')
  return url.origin
}

async function trustedAncestors(path: string): Promise<void> {
  for (let current = path; ; current = dirname(current)) {
    const info = await lstat(current)
    const rootSticky = info.uid === 0 && (info.mode & 0o1000) !== 0
    if (
      !info.isDirectory() ||
      (info.uid !== 0 && info.uid !== process.geteuid?.()) ||
      ((info.mode & 0o022) !== 0 && !rootSticky)
    )
      refuse('unsafe_config_directory')
    if (dirname(current) === current) break
  }
}

async function syncDirectory(path: string): Promise<void> {
  const directory = await open(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
  )
  try {
    await directory.sync()
  } finally {
    await directory.close()
  }
}

async function privateDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== process.geteuid?.() || (info.mode & 0o077) !== 0)
    refuse('unsafe_credential_directory')
}

async function credentialPath(): Promise<string> {
  if (process.platform !== 'linux') refuse('linux_required')
  const config = process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  if (!isAbsolute(config)) refuse('invalid_config_directory')
  // The application directory is private even when the shared XDG directory is public.
  const created = await mkdir(config, { recursive: true, mode: 0o700 })
  const base = await lstat(config)
  if (!base.isDirectory() || base.uid !== process.geteuid?.() || (base.mode & 0o022) !== 0)
    refuse('unsafe_config_directory')
  await trustedAncestors(config)
  if (created) {
    for (let current = config; ; current = dirname(current)) {
      await syncDirectory(current)
      if (current === dirname(created)) break
    }
  }
  const directory = join(config, 'sim-worker')
  await privateDirectory(directory)
  await syncDirectory(directory)
  await syncDirectory(config)
  return join(directory, 'credentials.json')
}

async function removeIfPresent(path: string): Promise<void> {
  try {
    await unlink(path)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
  }
}

async function lockCredentials(path: string) {
  const file = await open(
    join(dirname(path), 'credentials.lock'),
    constants.O_RDWR | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600
  )
  try {
    const info = await file.stat()
    if (
      !info.isFile() ||
      info.uid !== process.geteuid?.() ||
      (info.mode & 0o077) !== 0 ||
      info.nlink !== 1
    )
      refuse('unsafe_credential_lock')
    // flock locks the inherited open-file description; our descriptor retains it until close/crash.
    const result = spawnSync('flock', ['--nonblock', '--exclusive', '3'], {
      stdio: ['ignore', 'ignore', 'pipe', file.fd],
    })
    if (result.status !== 0)
      refuse(result.status === 1 ? 'credential_store_busy' : 'flock_required')
    return file
  } catch (error) {
    await file.close()
    throw error
  }
}

async function readCredential(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (
      !info.isFile() ||
      info.uid !== process.geteuid?.() ||
      (info.mode & 0o077) !== 0 ||
      info.nlink !== 1
    )
      refuse('unsafe_credential_file')
    if (info.size > 4096) refuse('invalid_credential_file')
    const buffer = new Uint8Array(4097)
    const { bytesRead } = await file.read(buffer, 0, buffer.length, 0)
    if (bytesRead > 4096) refuse('invalid_credential_file')
    let input: unknown
    try {
      input = JSON.parse(
        new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead))
      )
    } catch {
      return refuse('invalid_credential_file')
    }
    if (
      typeof input !== 'object' ||
      input === null ||
      !('platformUrl' in input) ||
      typeof input.platformUrl !== 'string'
    )
      refuse('invalid_credential_file')
    const { platformUrl, ...message } = input
    const parsed = workerMessageSchemas['join-response'].safeParse(message)
    if (!parsed.success) refuse('invalid_credential_file')
    return { ...parsed.data, platformUrl: platformOrigin(platformUrl) }
  } finally {
    await file.close()
  }
}

async function enrollmentPrompt(): Promise<string> {
  if (!stdin.isTTY || !stderr.isTTY) refuse('secret_prompt_requires_terminal')
  const previousRaw = stdin.isRaw
  stdin.setRawMode(true)
  stderr.write('Enrollment code (hidden): ')
  stdin.resume()
  try {
    return await new Promise<string>((resolve, reject) => {
      let secret = ''
      function finish(error?: string) {
        stdin.off('data', onData)
        stdin.off('end', onEnd)
        stdin.off('error', onEnd)
        process.off('SIGINT', onEnd)
        process.off('SIGTERM', onEnd)
        process.off('SIGHUP', onEnd)
        if (error) reject(new CliError(error))
        else resolve(secret)
      }
      function onEnd() {
        finish('secret_prompt_cancelled')
      }
      function onData(data: Buffer) {
        for (const byte of data) {
          if (byte === 3 || byte === 4) return finish('secret_prompt_cancelled')
          if (byte === 13 || byte === 10) return finish()
          if (byte === 127 || byte === 8) secret = secret.slice(0, -1)
          else if (
            (byte >= 48 && byte <= 57) ||
            (byte >= 65 && byte <= 90) ||
            (byte >= 97 && byte <= 122) ||
            byte === 45 ||
            byte === 95
          )
            secret += String.fromCharCode(byte)
          else return finish('invalid_enrollment_code')
          if (secret.length > 256) return finish('invalid_enrollment_code')
        }
      }
      process.once('SIGINT', onEnd)
      process.once('SIGTERM', onEnd)
      process.once('SIGHUP', onEnd)
      stdin.on('data', onData)
      stdin.once('end', onEnd)
      stdin.once('error', onEnd)
    })
  } finally {
    stdin.setRawMode(previousRaw)
    stdin.pause()
    stderr.write('\n')
  }
}

async function request(
  platformUrl: string,
  route: 'join' | 'me',
  body?: string,
  credential?: string,
  signal?: AbortSignal
) {
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') refuse('tls_verification_required')
  try {
    const response = await fetch(`${platformUrl}/api/workers/${route}`, {
      method: route === 'join' ? 'POST' : 'GET',
      redirect: 'error',
      signal: AbortSignal.any([AbortSignal.timeout(15_000), ...(signal ? [signal] : [])]),
      headers: body
        ? { 'Content-Type': 'application/json' }
        : { Authorization: `Bearer ${credential}` },
      body,
    })
    if (response.status !== (route === 'join' ? 201 : 200)) {
      await response.body?.cancel()
      refuse(response.status === 401 ? 'credential_rejected' : 'platform_request_failed')
    }
    if (!response.body) refuse('invalid_platform_response')
    return await readWorkerMessage(
      route === 'join'
        ? workerMessageSchemas['join-response']
        : workerMessageSchemas['join-response'].omit({ deviceCredential: true }),
      response.body
    )
  } catch (error) {
    if (error instanceof CliError) throw error
    refuse('platform_transport_or_response_failed')
  }
}

async function assertCredentialUnchanged(
  path: string,
  stored: Awaited<ReturnType<typeof readCredential>>
): Promise<void> {
  const current = await readCredential(path)
  if (
    current.workerId !== stored.workerId ||
    current.workspaceId !== stored.workspaceId ||
    current.platformUrl !== stored.platformUrl ||
    current.deviceCredential !== stored.deviceCredential
  )
    refuse('credential_changed')
}

async function connect(path: string): Promise<void> {
  const shutdown = createWorkerShutdown()
  let stopGateway: (() => Promise<void>) | undefined
  try {
    const stored = await readCredential(path)
    let directories: Awaited<ReturnType<typeof readWorkerDirectories>>
    try {
      directories = await readWorkerDirectories(join(dirname(path), 'config.json'))
    } catch {
      refuse('invalid_worker_config')
    }
    const identity = await request(
      stored.platformUrl,
      'me',
      undefined,
      stored.deviceCredential,
      shutdown.signal
    )
    if (identity.workerId !== stored.workerId || identity.workspaceId !== stored.workspaceId)
      refuse('platform_identity_mismatch')
    shutdown.signal.throwIfAborted()
    await assertCredentialUnchanged(path, stored)
    try {
      stopGateway = await startWorkerGateway(stored.workerId, directories)
    } catch {
      refuse('gateway_start_failed')
    }
    while (!shutdown.signal.aborted) {
      await assertCredentialUnchanged(path, stored)
      const deadline = new AbortController()
      const timer = setTimeout(() => deadline.abort(), 15_000)
      let receipt
      try {
        const response = await fetch(`${stored.platformUrl}/api/workers/heartbeat`, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.any([shutdown.signal, deadline.signal]),
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${stored.deviceCredential}`,
          },
          body: JSON.stringify({
            version: WORKER_PROTOCOL_VERSION,
            capabilities: ['sandbox'],
            directories: directories.map((directory) => directory.name),
          }),
        })
        if (response.status !== 200) {
          await response.body?.cancel()
          refuse(response.status === 401 ? 'credential_rejected' : 'platform_request_failed')
        }
        if (!response.body) refuse('invalid_platform_response')
        receipt = await readWorkerMessage(workerMessageSchemas['heartbeat-response'], response.body)
        if (receipt.workerId !== stored.workerId) refuse('platform_identity_mismatch')
      } catch (error) {
        if (error instanceof CliError) throw error
        refuse('platform_transport_or_response_failed')
      } finally {
        clearTimeout(timer)
      }
      shutdown.signal.throwIfAborted()
      writeWorkerOutput(receipt)
      await delay(receipt.heartbeatIntervalSeconds * 1_000, undefined, {
        signal: shutdown.signal,
      })
    }
  } catch (error) {
    if (!shutdown.signal.aborted) throw error
  } finally {
    shutdown.close()
    try {
      await stopGateway?.()
    } catch {
      refuse('gateway_shutdown_failed')
    }
  }
}

/** Linux foreground enrollment and sandbox presence; bearer material never appears in diagnostics. */
export async function runEnrollmentCli(args: string[]): Promise<void> {
  try {
    const [command, platformUrl, ...extra] = args
    if (
      !['join', 'identity', 'sign-out', 'connect'].includes(command ?? '') ||
      extra.length ||
      (command === 'join' ? !platformUrl : platformUrl !== undefined)
    )
      refuse('usage: join <platform-origin> | identity | sign-out | connect')
    const origin = command === 'join' && platformUrl ? platformOrigin(platformUrl) : undefined
    const path = await credentialPath()
    if (command === 'join' && origin) {
      const lock = await lockCredentials(path)
      const pending = join(dirname(path), 'credentials.pending')
      try {
        try {
          await lstat(path)
          refuse('already_joined_sign_out_first')
        } catch (error) {
          if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
        }
        await removeIfPresent(pending)
        const enrollmentCode = await enrollmentPrompt()
        const input = workerMessageSchemas['join-request'].safeParse({
          version: WORKER_PROTOCOL_VERSION,
          enrollmentCode,
          device: {
            name: hostname().slice(0, 128),
            platform: process.platform,
            capabilities: ['sandbox'],
          },
        })
        if (!input.success) refuse('invalid_enrollment_code')
        const response = await request(origin, 'join', JSON.stringify(input.data))
        const joined = workerMessageSchemas['join-response'].parse(response)
        const file = await open(
          pending,
          constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
          0o600
        )
        try {
          await file.writeFile(JSON.stringify({ platformUrl: origin, ...joined }))
          await file.sync()
        } finally {
          await file.close()
        }
        await rename(pending, path)
        await syncDirectory(dirname(path))
        writeWorkerOutput({
          version: joined.version,
          workerId: joined.workerId,
          workspaceId: joined.workspaceId,
        })
      } finally {
        try {
          await removeIfPresent(pending)
        } finally {
          await lock.close()
        }
      }
    } else if (command === 'connect') {
      await connect(path)
    } else if (command === 'identity') {
      const stored = await readCredential(path)
      const identity = await request(stored.platformUrl, 'me', undefined, stored.deviceCredential)
      if (identity.workerId !== stored.workerId || identity.workspaceId !== stored.workspaceId)
        refuse('platform_identity_mismatch')
      writeWorkerOutput(identity)
    } else if (command === 'sign-out') {
      const lock = await lockCredentials(path)
      try {
        // Unlink only: sign-out also removes corrupt credentials without following their targets.
        await removeIfPresent(path)
        await removeIfPresent(join(dirname(path), 'credentials.pending'))
        await syncDirectory(dirname(path))
      } finally {
        await lock.close()
      }
      writeWorkerOutput({ signedOut: true })
    } else refuse('usage: join <platform-origin> | identity | sign-out | connect')
  } catch (error) {
    reportWorkerError(error instanceof CliError ? error.message : 'credential_storage_failed')
  }
}
