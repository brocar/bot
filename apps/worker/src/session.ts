import { mkdirSync, mkdtempSync, statSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  SANDBOX_AGENT_ENV_PREFIX,
  SANDBOX_AGENT_EXPIRES_AT_ENV,
  SANDBOX_AGENT_HOST_ENV,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
  sandboxAgentTokenDigest,
} from '@sim/sandbox-agent-protocol'

/** Each session has a private control socket. Only the worker-created tree is disposable. */
export function startSession(token: string, expiresAtMs: number, directory?: string) {
  if (directory && !statSync(directory).isDirectory()) throw new Error('invalid_worker_directory')
  const scratch = mkdtempSync(join(tmpdir(), 'sim-worker-'))
  const socket = join(scratch, 'agent.sock')
  const cwd = directory ?? join(scratch, 'work')
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) =>
        !name.startsWith('SIM_WORKER_') &&
        !name.startsWith(SANDBOX_AGENT_ENV_PREFIX) &&
        name !== 'WORKER_GATEWAYS'
    )
  )
  const entry = resolve(import.meta.dir, '../../sandbox-agent/src/main.ts')
  try {
    if (!directory) mkdirSync(cwd, { mode: 0o700 })
    const child = Bun.spawn([process.execPath, '--no-env-file', entry], {
      cwd,
      env: {
        ...env,
        PWD: cwd,
        [SANDBOX_AGENT_HOST_ENV]: '127.0.0.1',
        [SANDBOX_AGENT_TOKEN_SHA256_ENV]: sandboxAgentTokenDigest(token),
        [SANDBOX_AGENT_EXPIRES_AT_ENV]: String(expiresAtMs),
        SIM_SANDBOX_AGENT_SOCKET: socket,
      },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'inherit',
    })
    return {
      scratch,
      socket,
      exited: child.exited,
      async dispose() {
        if (child.exitCode === null) child.kill('SIGTERM')
        await child.exited
        await rm(scratch, { recursive: true, force: true })
      },
    }
  } catch (error) {
    void rm(scratch, { recursive: true, force: true })
    throw error
  }
}
