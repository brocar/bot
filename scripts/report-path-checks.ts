import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:net'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { expect, it } from 'vitest'

const root = fileURLToPath(new URL('../', import.meta.url))
interface ReportPathChecksOptions {
  probe: string
  scratch: string
  privateRoot: string
  environmentPrefix: string
  databaseName: string
  rejection: string
  configurationReport: Record<string, unknown>
}

/** Exercises actual probe processes with independent suite-owned roots and report expectations. */
export function registerReportPathChecks(options: ReportPathChecksOptions) {
  const { rejection } = options

  // Failure modes: writable outside-root output, missing parent, overwrite, symlink escapes,
  // and an unrelated initialization failure being mistaken for a path denial.
  it.each([
    'outside',
    'missing-parent',
    'overwrite',
    'parent-symlink',
    'output-symlink',
    'configuration',
  ])(
    'distinguishes %s report-path refusal from execution and never reaches HTTP or SQL',
    async (mode) => {
      const scratch = resolve(root, options.scratch)
      mkdirSync(scratch, { recursive: true })
      const dir = mkdtempSync(join(scratch, 'report-path-'))
      const stage = join(dir, options.privateRoot)
      const outside = join(dir, 'outside')
      mkdirSync(stage)
      mkdirSync(outside)
      const sentinel = 'Preserve existing report bytes\n'
      const target = join(outside, 'target.json')
      writeFileSync(target, sentinel)
      let connections = 0
      const service = createServer((socket) => {
        connections++
        socket.destroy()
      })
      let child: ReturnType<typeof spawn> | undefined
      try {
        service.listen(0, '127.0.0.1')
        await once(service, 'listening')
        const address = service.address()
        if (!address || typeof address === 'string') throw new Error('Expected TCP address')
        let reportPath = join(stage, 'report.json')
        if (mode === 'outside') reportPath = join(outside, 'report.json')
        if (mode === 'missing-parent') reportPath = join(stage, 'missing/report.json')
        if (mode === 'overwrite') writeFileSync(reportPath, sentinel)
        if (mode === 'parent-symlink') {
          symlinkSync(outside, join(stage, 'parent-link'))
          reportPath = join(stage, 'parent-link/report.json')
        }
        if (mode === 'output-symlink') symlinkSync(target, reportPath)
        child = spawn('bun', ['--no-env-file', resolve(root, options.probe)], {
          cwd: resolve(root, 'apps/sim'),
          env: {
            PATH: process.env.PATH,
            HOME: dir,
            CI: 'true',
            RUNNER_TEMP: dir,
            [`${options.environmentPrefix}_REPORT_PATH`]: reportPath,
            [`${options.environmentPrefix}_BASE_URL`]: `http://127.0.0.1:${address.port}`,
            [`${options.environmentPrefix}_DATABASE_URL`]: `postgres://postgres:fixture@127.0.0.1:${address.port}/${options.databaseName}`,
            ...(mode === 'configuration'
              ? { [`${options.environmentPrefix}_BASE_URL`]: 'invalid' }
              : {}),
          },
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 4000,
        })
        let output = ''
        child.stdout?.on('data', (chunk: Buffer) => {
          output += chunk.toString()
        })
        child.stderr?.on('data', (chunk: Buffer) => {
          output += chunk.toString()
        })
        const [code, signal] = await once(child, 'close')
        expect(signal).toBeNull()
        expect(code).toBe(1)
        expect(connections).toBe(0)
        expect(readFileSync(target, 'utf8')).toBe(sentinel)
        if (mode === 'configuration') {
          expect(output).not.toContain(rejection)
          expect(JSON.parse(readFileSync(reportPath, 'utf8'))).toMatchObject(
            options.configurationReport
          )
        } else {
          expect(output).toContain(rejection)
          if (mode === 'overwrite' || mode === 'output-symlink') {
            expect(readFileSync(reportPath, 'utf8')).toBe(sentinel)
          } else {
            expect(existsSync(reportPath)).toBe(false)
          }
          expect(existsSync(join(stage, 'missing'))).toBe(false)
          expect(existsSync(join(outside, 'report.json'))).toBe(false)
        }
      } finally {
        if (child && child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL')
          await once(child, 'close')
        }
        await new Promise<void>((done, reject) =>
          service.close((error) => (error ? reject(error) : done()))
        )
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
}
