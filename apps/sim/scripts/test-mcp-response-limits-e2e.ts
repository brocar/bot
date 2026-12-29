import assert from 'node:assert/strict'
import { open } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createLogger } from '@sim/logger'
import { runMcpModelRoundTrip } from '@/scripts/mcp-model-roundtrip'

/** Exercises P1/P2's bounded response contract over real loopback HTTP without platform credentials. */
const logger = createLogger('McpResponseLimitsE2E')
const MAX_BYTES = 1024 * 1024
const expected = { marker: 'P5-local-fixture-é', total: 10, count: 3 }
const fixtureUrl = 'http://127.0.0.1:1/ok'
const MODES = [
  'normal',
  'exact',
  'oversized',
  'interrupted',
  'aborted',
  'status',
  'content-type',
] as const
const checks: { name: string; passed: boolean }[] = []
const reportPath = process.env.MCP_RESPONSE_LIMITS_E2E_REPORT_PATH
assert(reportPath, 'A new caller-owned report path is required')
const report = await open(reportPath, 'wx', 0o600)

try {
  for (const mode of MODES) {
    let executions = 0
    let requests = 0
    let closeResponse: (() => void) | undefined
    const responseClosed = new Promise<void>((done) => {
      closeResponse = done
    })
    const controller = new AbortController()
    const server = createServer((request, response) => {
      request.resume()
      requests++
      response.once('close', () => closeResponse?.())
      if (mode === 'status' || mode === 'content-type') {
        response.writeHead(mode === 'status' ? 503 : 200, {
          'content-type': mode === 'content-type' ? 'text/plain' : 'application/json',
        })
        // Leave the stream open so only client cancellation can satisfy the close check.
        response.write('partial')
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' })
      const message =
        requests === 1
          ? {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'p5_call',
                  type: 'function',
                  function: {
                    name: 'http_request',
                    arguments: JSON.stringify({ url: fixtureUrl, method: 'GET' }),
                  },
                },
              ],
            }
          : { role: 'assistant', content: JSON.stringify(expected) }
      const body = JSON.stringify({
        choices: [
          {
            message,
            finish_reason: requests === 1 ? 'tool_calls' : 'stop',
          },
        ],
      })
      response.write(body)
      if (mode === 'interrupted' || mode === 'aborted') {
        // A complete, actionable JSON prefix must not dispatch before the transport finishes.
        const timer = setTimeout(() => {
          if (mode === 'interrupted') response.destroy(new Error('P5_PRIVATE_TRANSPORT_SENTINEL'))
          else controller.abort(new Error('P5_PRIVATE_ABORT_SENTINEL'))
        }, 20)
        response.once('close', () => clearTimeout(timer))
        return
      }
      if (mode !== 'normal') {
        const remaining = MAX_BYTES - Buffer.byteLength(body)
        response.write(' '.repeat(remaining))
        if (mode === 'oversized') {
          response.write(' ')
          return
        }
      }
      response.end()
    })
    const evidence: Record<string, unknown> = {}
    try {
      await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
      const address = server.address()
      assert(address && typeof address !== 'string')
      const run = () =>
        runMcpModelRoundTrip({
          endpoint: `http://127.0.0.1:${address.port}/v1/chat/completions`,
          model: 'p5-protocol-fixture',
          fixtureUrl,
          expected,
          publishedParams: { url: { type: 'string' }, method: { type: 'string' } },
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
          executionCount: () => executions,
          evidence,
          invoke: async () => {
            executions++
            return {
              data: {
                toolId: 'http_request',
                status: 'succeeded',
                error: null,
                output: { status: 200, data: expected },
              },
            }
          },
        })
      if (mode === 'normal' || mode === 'exact') {
        await run()
        assert.equal(executions, 1)
        assert.equal(requests, 2)
        assert.deepEqual(evidence.final, expected)
      } else {
        const failures = {
          oversized: { name: 'PayloadSizeLimitError' },
          aborted: { message: 'P5_PRIVATE_ABORT_SENTINEL' },
          interrupted: { name: 'TypeError' },
          status: { code: 'ERR_ASSERTION', actual: 503 },
          'content-type': { code: 'ERR_ASSERTION', actual: 'text/plain' },
        }
        await assert.rejects(run, failures[mode])
        assert.equal(executions, 0, 'Incomplete or oversized turns must not dispatch')
        assert.equal(requests, 1)
        assert.equal(evidence.mcpExecutions, 0)
        assert.equal(evidence.phase, 'first inference')
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        await Promise.race([
          responseClosed,
          new Promise<never>((_, reject) => {
            const deadline = mode === 'status' || mode === 'content-type' ? 500 : 2_000
            timer = setTimeout(
              () => reject(new Error('Response connection not released')),
              deadline
            )
          }),
        ])
      } finally {
        clearTimeout(timer)
      }
      checks.push({ name: mode, passed: true })
    } catch {
      checks.push({ name: mode, passed: false })
      process.exitCode = 1
    } finally {
      server.closeAllConnections()
      await new Promise<void>((done) => server.close(() => done()))
    }
  }
} finally {
  try {
    await report.writeFile(
      `${JSON.stringify(
        {
          suite: 'P5 MCP response limits',
          checks,
          passed: checks.length === MODES.length && checks.every((check) => check.passed),
        },
        null,
        2
      )}\n`
    )
  } finally {
    await report.close()
  }
}
logger.info('Response limit checks finished', { checks: checks.length, passed: !process.exitCode })
