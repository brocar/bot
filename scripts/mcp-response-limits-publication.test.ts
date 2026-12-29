import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))
const scratch = resolve(root, '.tmp/P9')
const directories: string[] = []
const modes = ['normal', 'exact', 'oversized', 'interrupted', 'aborted', 'status', 'content-type']
const privateSentinel = 'P9_PRIVATE_FAILURE_SENTINEL'

function fixture() {
  mkdirSync(scratch, { recursive: true })
  const dir = mkdtempSync(join(scratch, 'response-limits-'))
  directories.push(dir)
  const stage = join(dir, 'private')
  const publicDir = join(dir, 'public')
  mkdirSync(stage)
  mkdirSync(publicDir)
  return { dir, stage, publicDir, report: join(stage, 'mcp-response-limits-report.json') }
}

type Fixture = ReturnType<typeof fixture>

function probe(f: Fixture, preload?: string) {
  const path = join(f.dir, 'preload.ts')
  if (preload) writeFileSync(path, preload)
  return spawnSync(
    'bun',
    [
      '--no-env-file',
      ...(preload ? ['--preload', path] : []),
      resolve(root, 'apps/sim/scripts/test-mcp-response-limits-e2e.ts'),
    ],
    {
      cwd: resolve(root, 'apps/sim'),
      env: { PATH: process.env.PATH, HOME: f.dir, MCP_RESPONSE_LIMITS_E2E_REPORT_PATH: f.report },
      encoding: 'utf8',
      timeout: 10_000,
    }
  )
}

function publish(f: Fixture, runnerExit: number) {
  return spawnSync(
    'bash',
    [
      resolve(root, '.github/scripts/publish-mcp-tooling-reports.sh'),
      f.stage,
      f.publicDir,
      String(runnerExit),
    ],
    { env: { PATH: process.env.PATH }, encoding: 'utf8', timeout: 10_000 }
  )
}

function json(path: string) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function seedCompanionReports(f: Fixture) {
  for (const mode of ['tooling', 'scope', 'forced-failure']) {
    const forced = mode === 'forced-failure'
    const count = mode === 'scope' ? 17 : 10
    writeFileSync(
      join(f.stage, `mcp-${mode}-report.json`),
      JSON.stringify({
        suite: mode === 'scope' ? 'P3 MCP scope decision' : 'P1 MCP tooling',
        passed: !forced,
        credentialsRemoved: true,
        evidence: {
          cleanup: { keys: 0, users: 0, workspaces: 0, projects: 0 },
          fixtureRequests: mode === 'scope' ? 8 : 4,
        },
        checks: Array.from({ length: count }, (_, index) => ({
          name:
            index === count - 1
              ? 'remove disposable identities, workspaces and credentials'
              : index === 0 && forced
                ? 'forced failure report control'
                : 'delete both temporary credentials and require immediate MCP/direct rejection',
          status: index === 0 && forced ? 'failed' : 'passed',
          durationMs: 1,
        })),
      })
    )
  }
}

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// Failure modes: transport rejection loses the failed report, diagnostics escape publication,
// an invalid check contract is accepted, and a write rejection leaks the report descriptor.
it('publishes the real loopback response checks without raw diagnostics', () => {
  const f = fixture()
  const result = probe(f)
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(0)
  expect(json(f.report)).toEqual({
    suite: 'P5 MCP response limits',
    checks: modes.map((name) => ({ name, passed: true })),
    passed: true,
  })
  seedCompanionReports(f)
  const publication = publish(f, 0)
  expect(publication.status).toBe(0)
  expect(json(join(f.publicDir, 'mcp-response-limits-report.json'))).toEqual({
    status: 'passed',
    checks: modes.map((_, index) => ({ index, passed: true })),
  })
})

it('retains a failed real HTTP probe as a redacted artifact after the runner fails', () => {
  const f = fixture()
  const result = probe(
    f,
    `
    import { mock } from 'bun:test'
    import * as http from 'node:http'
    const createServer = http.createServer
    mock.module('node:http', () => ({ ...http, createServer: (listener) =>
      createServer((request, response) => {
        const writeHead = response.writeHead.bind(response)
        response.writeHead = (_status, headers) => writeHead(502, headers)
        listener(request, response)
      })
    }))
  `
  )
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(1)
  expect(json(f.report)).toEqual({
    suite: 'P5 MCP response limits',
    checks: modes.map((name) => ({ name, passed: false })),
    passed: false,
  })
  const raw = json(f.report)
  writeFileSync(f.report, JSON.stringify({ ...raw, diagnostic: privateSentinel }))
  expect(publish(f, 1).status).toBe(0)
  const artifact = join(f.publicDir, 'mcp-response-limits-report.json')
  expect(json(artifact)).toEqual({
    status: 'failed',
    checks: modes.map((_, index) => ({ index, passed: false })),
  })
  expect(readFileSync(artifact, 'utf8')).not.toContain(privateSentinel)
  expect(json(join(f.publicDir, 'mcp-runner-report.json'))).toEqual({ status: 'failed' })
})

it.each(['missing', 'duplicate', 'inconsistent', 'nonboolean'])(
  'rejects a %s response-check contract instead of publishing a false success',
  (mode) => {
    const f = fixture()
    const checks: { name: string; passed: unknown }[] = modes.map((name) => ({
      name,
      passed: true,
    }))
    if (mode === 'missing') checks.pop()
    if (mode === 'duplicate') checks[4] = { name: 'normal', passed: true }
    if (mode === 'nonboolean') checks[4] = { name: 'aborted', passed: privateSentinel }
    writeFileSync(
      f.report,
      JSON.stringify({
        suite: 'P5 MCP response limits',
        checks,
        passed: mode !== 'inconsistent',
        diagnostic: privateSentinel,
      })
    )
    expect(publish(f, 1).status).toBe(1)
    expect(json(join(f.publicDir, 'mcp-response-limits-report.json'))).toMatchObject({
      status: 'failed',
      publication: 'rejected',
    })
    expect(
      readFileSync(join(f.publicDir, 'mcp-response-limits-report.json'), 'utf8')
    ).not.toContain(privateSentinel)
  }
)

it('retains a valid failed limits report but refuses a green runner outcome', () => {
  const f = fixture()
  seedCompanionReports(f)
  writeFileSync(
    f.report,
    JSON.stringify({
      suite: 'P5 MCP response limits',
      checks: modes.map((name) => ({ name, passed: name !== 'oversized' })),
      passed: false,
      diagnostic: privateSentinel,
    })
  )
  expect(publish(f, 0).status).toBe(1)
  expect(json(join(f.publicDir, 'mcp-response-limits-report.json'))).toEqual({
    status: 'failed',
    checks: modes.map((name, index) => ({ index, passed: name !== 'oversized' })),
  })
  expect(json(join(f.publicDir, 'mcp-runner-report.json'))).toEqual({ status: 'failed' })
})

it('closes the real report descriptor even when writing its report rejects', () => {
  const f = fixture()
  const evidence = join(f.dir, 'closure.json')
  const result = probe(
    f,
    `
    import { mock } from 'bun:test'
    import * as fs from 'node:fs/promises'
    import { writeFileSync } from 'node:fs'
    const open = fs.open
    mock.module('node:fs/promises', () => ({ ...fs, open: async (...args) => {
      const handle = await open(...args)
      const descriptor = handle.fd
      const close = handle.close.bind(handle)
      handle.writeFile = async () => { throw new Error('${privateSentinel}') }
      handle.close = async () => {
        await close()
        let closed = false
        try { await handle.stat() } catch (error) { closed = error.code === 'EBADF' }
        writeFileSync(${JSON.stringify(evidence)}, JSON.stringify({ descriptor, closed }))
      }
      return handle
    }}))
  `
  )
  expect(result.error).toBeUndefined()
  expect(result.status).toBe(1)
  expect(result.stderr).toContain(privateSentinel)
  expect(json(evidence)).toMatchObject({ closed: true })
  expect(json(evidence).descriptor).toBeGreaterThanOrEqual(0)
})
