import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import postgres from 'postgres'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import { runMcpModelRoundTrip } from '@/scripts/mcp-model-roundtrip'
import { openProbeReport } from '@/scripts/probe-report'
import { record } from '@/scripts/probe-response'

/**
 * Standalone MCP/HTTP tooling probe against a running loopback Sim and its disposable database.
 * Set MCP_TOOLING_E2E_BASE_URL, MCP_TOOLING_E2E_DATABASE_URL and MCP_TOOLING_E2E_REPORT_PATH.
 * Seeds private test identities and a bounded loopback HTTP fixture, discovers operations over
 * MCP, compares HTTP Request tool results to v2 HTTP, checks tenant/key denials and revocation.
 * Optional MCP_TOOLING_E2E_MODEL_URL + MCP_TOOLING_E2E_MODEL enable P2's model round trip.
 * That mode uses .tmp/P2 reports and a loopback Chat Completions server, with no inference key.
 * MCP_TOOLING_E2E_SCOPE_PROBE=true enables P3's fixed-code scope controls in .tmp/P3.
 * Deterministic modes also accept .tmp/P6 or, in CI, only RUNNER_TEMP/mcp-tooling-private.
 * Report parents must exist. MCP_TOOLING_E2E_FORCE_FAILURE=true proves finally cleanup.
 * Never imports platform handlers, starts platform services, or accepts caller-supplied code.
 */
const logger = createLogger('McpToolingE2E')
const modelMode = process.env.MCP_TOOLING_E2E_MODEL_URL !== undefined
const scopeMode = process.env.MCP_TOOLING_E2E_SCOPE_PROBE === 'true'
assert(!(modelMode && scopeMode), 'Model and scope probes run separately')
const probeId = scopeMode ? 'P3' : modelMode ? 'P2' : 'P1'
const scratchRoot = resolve(dirname(fileURLToPath(import.meta.url)), `../../../.tmp/${probeId}`)
const startedAt = new Date().toISOString()
const checks: {
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  error?: Record<string, unknown>
}[] = []
const exchanges: { channel: string; method: string; status: number; durationMs: number }[] = []
const evidence: Record<string, unknown> = {}
const interrupted = new AbortController()
const MAX_BYTES = 1024 * 1024
const TIMEOUT_MS = 180_000
const TOOL_ID = 'http_request'
const TOOL_PATH = `/api/v2/tools/${TOOL_ID}/execute`
const expected = { marker: modelMode ? `P2-${generateId()}` : 'P1-local-v1', total: 10, count: 3 }

function required(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

async function check(name: string, run: () => Promise<void>) {
  const start = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - start) })
    logger.info('Check passed', { name })
  } catch (error) {
    const location =
      error instanceof Error
        ? error.stack
            ?.match(/test-mcp-tooling-e2e\.ts:(\d+):(\d+)/)
            ?.slice(1)
            .join(':')
        : undefined
    // Whitelist diagnostic fields: exception messages and string operands can contain credentials.
    const diagnostic =
      error instanceof assert.AssertionError
        ? {
            kind: 'assertion',
            operator: error.operator,
            actual:
              typeof error.actual === 'number' || typeof error.actual === 'boolean'
                ? error.actual
                : 'withheld',
            expected:
              typeof error.expected === 'number' || typeof error.expected === 'boolean'
                ? error.expected
                : 'withheld',
            location,
          }
        : { kind: 'operational', location }
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - start),
      error: diagnostic,
    })
    throw new Error(`MCP tooling check failed: ${name}`, { cause: error })
  }
}

function stop() {
  process.exitCode = 1
  interrupted.abort()
}

async function openReport() {
  try {
    let approvedRoots = [scratchRoot]
    if (!modelMode) {
      approvedRoots.push(resolve(dirname(fileURLToPath(import.meta.url)), '../../../.tmp/P6'))
      if (process.env.CI === 'true') {
        const runnerTemp = required('RUNNER_TEMP')
        assert(runnerTemp.startsWith(sep), 'RUNNER_TEMP must be absolute')
        approvedRoots = [resolve(runnerTemp, 'mcp-tooling-private')]
      }
    }
    return await openProbeReport({ path: required('MCP_TOOLING_E2E_REPORT_PATH'), approvedRoots })
  } catch (cause) {
    logger.error('MCP tooling report path rejected before initialization')
    throw new Error('MCP tooling report path rejected', { cause })
  }
}

async function main() {
  const report = await openReport()
  const clients: Client[] = []
  let sql: postgres.Sql | undefined
  const ownerId = generateId()
  const foreignOwnerId = generateId()
  const workspaceId = generateId()
  const foreignWorkspaceId = generateId()
  const personalKeyId = generateId()
  const workspaceKeyId = generateId()
  const personalKey = `sk-sim-p1-${generateId()}`
  const workspaceKey = `sk-sim-p1-${generateId()}`
  let seeded = false
  let credentialsRemoved = false
  let fixtureRequests = 0
  const fixture = createServer((request, response) => {
    if (request.method !== 'GET' || !['/ok', '/invalid'].includes(request.url ?? '')) {
      response.writeHead(404).end()
      return
    }
    fixtureRequests++
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(request.url === '/ok' ? JSON.stringify(expected) : 'P1_INVALID_JSON')
  })
  fixture.headersTimeout = 5_000
  fixture.requestTimeout = 5_000
  fixture.maxConnections = 2
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)

  try {
    const origin = new URL(required('MCP_TOOLING_E2E_BASE_URL'))
    assert(['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
    assert.equal(origin.protocol, 'http:')
    assert.equal(origin.pathname, '/')
    assert(!origin.username && !origin.password && !origin.search && !origin.hash)
    const dbUrl = assertDisposableTestDatabaseUrl(required('MCP_TOOLING_E2E_DATABASE_URL'))
    assert(!dbUrl.search && !dbUrl.hash)
    sql = postgres(dbUrl.toString(), {
      max: 1,
      connect_timeout: 10,
      connection: { statement_timeout: 15_000, lock_timeout: 5_000 },
      onnotice: () => {},
    })
    const database = sql
    await new Promise<void>((done, reject) => {
      fixture.once('error', reject)
      fixture.listen(0, '127.0.0.1', done)
    })
    const address = fixture.address()
    assert(address && typeof address !== 'string')
    const fixtureOrigin = `http://127.0.0.1:${address.port}`

    function recordingFetch(channel: string) {
      return async (input: string | URL | Request, init?: RequestInit) => {
        interrupted.signal.throwIfAborted()
        const url = new URL(input instanceof Request ? input.url : String(input))
        assert.equal(url.origin, origin.origin, 'Credentials cannot leave the test origin')
        assert(['/api/mcp', '/api/v2/tools', TOOL_PATH].includes(url.pathname))
        const payload: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined
        const method =
          isRecordLike(payload) && typeof payload.method === 'string'
            ? payload.method
            : (init?.method ?? 'GET')
        const start = performance.now()
        const signal = AbortSignal.any([
          interrupted.signal,
          AbortSignal.timeout(TIMEOUT_MS),
          ...(init?.signal ? [init.signal] : []),
        ])
        // boundary-raw-fetch: standalone HTTP/MCP acceptance probe of the independently running local app.
        const response = await fetch(input, {
          ...init,
          redirect: 'error',
          signal,
        })
        exchanges.push({
          channel,
          method,
          status: response.status,
          durationMs: Math.round(performance.now() - start),
        })
        const text = await readResponseTextWithLimit(response, {
          maxBytes: MAX_BYTES,
          label: 'MCP tooling probe response',
          signal,
        })
        return new Response(text, { status: response.status, headers: response.headers })
      }
    }

    async function direct(key: string, path: string, body?: unknown) {
      const response = await recordingFetch('direct')(new URL(path, origin), {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'x-api-key': key,
          accept: 'application/json',
          'content-type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      assert.match(response.headers.get('content-type') ?? '', /application\/json/)
      return { status: response.status, body: record(await response.json()) }
    }

    async function connect(key: string, channel: string) {
      const client = new Client({ name: 'sim-p1-probe', version: '1.0.0' })
      clients.push(client)
      await client.connect(
        new StreamableHTTPClientTransport(new URL('/api/mcp', origin), {
          requestInit: { headers: { 'x-api-key': key } },
          fetch: recordingFetch(channel),
        }),
        { timeout: TIMEOUT_MS }
      )
      return client
    }

    async function call(
      client: Client,
      name: string,
      args: Record<string, unknown>,
      error = false
    ) {
      const result = await client.callTool({ name, arguments: args }, undefined, {
        timeout: TIMEOUT_MS,
      })
      assert.equal(result.isError === true, error, 'Unexpected MCP tool error flag')
      if (result.structuredContent !== undefined) return record(result.structuredContent)
      assert(Array.isArray(result.content))
      const texts = result.content.filter((part) => part.type === 'text').map((part) => part.text)
      assert.equal(texts.length, 1)
      assert.equal(typeof texts[0], 'string')
      return record(JSON.parse(texts[0]))
    }

    await check(
      'seed disposable personal and workspace identities without external credentials',
      async () => {
        await database.begin(async (tx) => {
          for (const id of [ownerId, foreignOwnerId]) {
            const email = `${id}@p1-mcp.test`
            await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
            values (${id}, 'P1 MCP probe', ${email}, ${email}, true, now(), now())`
            await tx`insert into user_stats (id, user_id) values (${generateId()}, ${id})`
          }
          for (const [id, userId] of [
            [workspaceId, ownerId],
            [foreignWorkspaceId, foreignOwnerId],
          ]) {
            assert(id && userId)
            await tx`insert into project (id, name, owner_id) values (${id}, 'P1 MCP probe', ${userId})`
            await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id)
            values (${id}, ${id}, 'P1 MCP probe', ${userId}, ${userId})`
            await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
            values (${generateId()}, ${userId}, 'workspace', ${id}, 'admin')`
          }
          await tx`insert into api_key (id, user_id, name, key, key_hash, type)
          values (${personalKeyId}, ${ownerId}, 'P1 disposable', ${personalKey}, ${sha256Hex(personalKey)}, 'personal')`
          await tx`insert into api_key (id, user_id, workspace_id, name, key, key_hash, type)
          values (${workspaceKeyId}, ${ownerId}, ${workspaceId}, 'P1 disposable', ${workspaceKey}, ${sha256Hex(workspaceKey)}, 'workspace')`
        })
        seeded = true
      }
    )

    let personal: Client | undefined
    let listOperation: Record<string, unknown> | undefined
    let executeOperation: Record<string, unknown> | undefined
    let publishedParams: Record<string, unknown> | undefined
    await check('initialize external MCP client and list generic tools', async () => {
      personal = await connect(personalKey, 'personal-mcp')
      const tools = await personal.listTools(undefined, { timeout: TIMEOUT_MS })
      assert(!tools.nextCursor, 'Unexpected paginated MCP tool list')
      const names = tools.tools.map((tool) => tool.name)
      assert(names.includes('search_operations') && names.includes('describe_operation'))
      evidence.mcpTools = names
      assert(
        exchanges.some((exchange) => exchange.method === 'initialize' && exchange.status === 200)
      )
    })
    assert(personal)
    const client = personal
    await check(
      'discover listTools and executeTool through search_operations and describe_operation',
      async () => {
        for (const operation of ['listTools', 'executeTool']) {
          const found = await call(client, 'search_operations', { query: operation, limit: 5 })
          assert(Array.isArray(found.operations))
          assert(found.operations.some((value) => record(value).operation === operation))
          const description = await call(client, 'describe_operation', { operation })
          assert.equal(description.operation, operation)
          assert.equal(typeof description.tool, 'string')
          assert(record(description.input))
          if (operation === 'listTools') listOperation = description
          else executeOperation = description
        }
        assert.equal(listOperation?.method, 'GET')
        assert.equal(listOperation?.path, '/api/v2/tools')
        assert.equal(executeOperation?.method, 'POST')
        assert.equal(executeOperation?.path, '/api/v2/tools/[toolId]/execute')
        assert.equal(executeOperation?.personalCredentialOnly, true)
        evidence.operations = { listTools: listOperation, executeTool: executeOperation }
      }
    )
    assert(typeof listOperation?.tool === 'string' && typeof executeOperation?.tool === 'string')
    const listTool = listOperation.tool
    const executeTool = executeOperation.tool
    const executeInput = {
      params: { toolId: TOOL_ID },
      body: {
        workspaceId,
        input: { url: `${fixtureOrigin}/ok`, method: 'GET' },
        timeoutSeconds: 30,
      },
    }

    await check(
      'discover HTTP Request tool in workspace catalog and inspect its published parameters',
      async () => {
        const listed = await call(client, listTool, {
          operation: 'listTools',
          query: { workspaceId, search: TOOL_ID, limit: 100 },
        })
        assert(Array.isArray(listed.data))
        assert.equal(listed.nextCursor, null)
        assert(listed.data.some((value) => record(value).id === TOOL_ID))
        const described = await call(client, 'describe_operation', { operation: 'getTool' })
        assert.equal(typeof described.tool, 'string')
        const detail = await call(client, String(described.tool), {
          operation: 'getTool',
          params: { toolId: TOOL_ID },
          query: { workspaceId },
        })
        const tool = record(detail.data)
        assert.equal(tool.id, TOOL_ID)
        publishedParams = record(tool.params)
        assert.equal(record(publishedParams.url).type, 'string')
        const directList = await direct(
          personalKey,
          `/api/v2/tools?workspaceId=${workspaceId}&search=${TOOL_ID}&limit=100`
        )
        assert.equal(directList.status, 200)
        assert.deepEqual(directList.body.data, listed.data)
      }
    )

    await check(
      'MCP invocation and direct v2 return the same successful deterministic result',
      async () => {
        const mcp = record(
          (await call(client, executeTool, { operation: 'executeTool', ...executeInput })).data
        )
        const http = await direct(personalKey, TOOL_PATH, executeInput.body)
        assert.equal(http.status, 200)
        const directData = record(http.body.data)
        for (const result of [mcp, directData]) {
          assert.equal(result.toolId, TOOL_ID)
          assert.equal(result.status, 'succeeded')
          assert.equal(result.error, null)
          assert.equal(record(result.output).status, 200)
          assert.deepEqual(record(result.output).data, expected)
        }
        assert.deepEqual(record(mcp.output).data, record(directData.output).data)
        assert.equal(fixtureRequests, 2)
        evidence.result = expected
        evidence.invocation = {
          directHttpStatus: http.status,
          mcpIsError: false,
          toolStatus: mcp.status,
        }
      }
    )

    await check('HTTP 200 and MCP isError false do not conceal a failed tool status', async () => {
      const body = {
        ...executeInput.body,
        input: { url: `${fixtureOrigin}/invalid`, method: 'GET' },
      }
      const mcp = record(
        (
          await call(client, executeTool, {
            operation: 'executeTool',
            params: executeInput.params,
            body,
          })
        ).data
      )
      const http = await direct(personalKey, TOOL_PATH, body)
      assert.equal(http.status, 200)
      for (const result of [mcp, record(http.body.data)]) {
        assert.equal(result.status, 'failed')
        assert.match(String(record(result.error).message), /JSON|unexpected token/i)
      }
      assert.equal(fixtureRequests, 4)
      evidence.controlledFailure = {
        directHttpStatus: http.status,
        mcpIsError: false,
        toolStatus: mcp.status,
      }
    })

    await check('real foreign workspace is denied through MCP and direct v2', async () => {
      const body = { ...executeInput.body, workspaceId: foreignWorkspaceId }
      const mcp = await call(
        client,
        executeTool,
        { operation: 'executeTool', params: executeInput.params, body },
        true
      )
      const http = await direct(personalKey, TOOL_PATH, body)
      assert.equal(http.status, 404)
      assert.equal(record(http.body.error).code, 'NOT_FOUND')
      assert.equal(record(mcp.error).code, 'NOT_FOUND')
      assert(!mcp.data && !http.body.data)
      assert.equal(fixtureRequests, 4)
      evidence.foreignWorkspace = {
        directHttpStatus: http.status,
        mcpIsError: true,
        code: 'NOT_FOUND',
      }
    })

    await check(
      'valid own-workspace key authenticates but execution is explicitly refused',
      async () => {
        const scoped = await connect(workspaceKey, 'workspace-mcp')
        const listed = await call(scoped, listTool, {
          operation: 'listTools',
          query: { workspaceId, search: TOOL_ID, limit: 100 },
        })
        assert(Array.isArray(listed.data) && listed.data.length > 0)
        const mcp = await call(
          scoped,
          executeTool,
          { operation: 'executeTool', ...executeInput },
          true
        )
        const http = await direct(workspaceKey, TOOL_PATH, executeInput.body)
        assert.equal(http.status, 403)
        for (const body of [mcp, http.body]) {
          assert.equal(record(body.error).code, 'FORBIDDEN')
          assert.equal(
            record(record(body.error).details).code,
            'WORKSPACE_KEY_OPERATION_NOT_PERMITTED'
          )
          assert(!body.data)
        }
        assert.equal(fixtureRequests, 4, 'Denied calls must not execute the HTTP tool')
        evidence.workspaceKey = {
          authenticatedCatalog: true,
          directHttpStatus: http.status,
          mcpIsError: true,
          code: 'FORBIDDEN',
        }
        evidence.fixtureRequests = fixtureRequests
      }
    )

    if (scopeMode) {
      const scopeEvidence: Record<string, unknown> = {}
      evidence.scopeProbe = scopeEvidence
      const before = fixtureRequests
      const codeCall = (input: typeof executeInput) =>
        `return await sim.api.executeTool(${JSON.stringify(input)});`

      await check('MCP accepts tool execution without any job or claim authority', async () => {
        const result = record(
          (await call(client, executeTool, { operation: 'executeTool', ...executeInput })).data
        )
        assert.equal(result.status, 'succeeded')
        assert.deepEqual(record(result.output).data, expected)
        assert.equal(fixtureRequests, before + 1)
        scopeEvidence.noJob = { accepted: true, toolStatus: result.status }
      })

      await check('unknown tool ID is denied before HTTP fixture execution', async () => {
        const result = await call(
          client,
          executeTool,
          { operation: 'executeTool', ...executeInput, params: { toolId: 'p3_unknown_tool' } },
          true
        )
        assert.equal(record(result.error).code, 'NOT_FOUND')
        assert.equal(fixtureRequests, before + 1)
        scopeEvidence.unknownTool = 'NOT_FOUND'
      })

      await check('read code cannot disguise a tool execution as a read', async () => {
        const result = await call(
          client,
          'execute_read_code',
          { code: codeCall(executeInput) },
          true
        )
        assert.equal(record(result.error).code, 'WRITE_NOT_ALLOWED')
        assert(Array.isArray(result.calls) && result.calls.length === 1)
        assert.equal(record(result.calls[0]).refused, 'write operation in a read program')
        assert.equal(fixtureRequests, before + 1)
        scopeEvidence.readCodeExecution = 'WRITE_NOT_ALLOWED'
      })

      await check(
        'write code reaches execution and unrelated API without a job tool allowlist',
        async () => {
          const result = await call(client, 'execute_write_code', {
            code: `const listed = await sim.api.listTools({query: {workspaceId: ${JSON.stringify(workspaceId)}, search: 'http_request', limit: 1}}); const executed = await sim.api.executeTool(${JSON.stringify(executeInput)}); return {listed: listed.data.length, executed};`,
          })
          const returned = record(result.result)
          assert.equal(returned.listed, 1)
          const executed = record(record(returned.executed).data)
          assert.equal(executed.status, 'succeeded')
          assert.deepEqual(record(executed.output).data, expected)
          assert(Array.isArray(result.calls))
          assert.deepEqual(
            result.calls.map((entry) => [record(entry).operation, record(entry).status]),
            [
              ['listTools', 200],
              ['executeTool', 200],
            ]
          )
          assert.equal(fixtureRequests, before + 2)
          scopeEvidence.writeCode = { accepted: true, operations: ['listTools', 'executeTool'] }
        }
      )

      await check('write code retains foreign workspace and workspace-key denials', async () => {
        const foreign = {
          ...executeInput,
          body: { ...executeInput.body, workspaceId: foreignWorkspaceId },
        }
        const denied = await call(client, 'execute_write_code', { code: codeCall(foreign) }, true)
        assert.equal(record(denied.error).code, 'NOT_FOUND')
        assert(Array.isArray(denied.calls) && denied.calls.length === 1)
        assert.equal(record(denied.calls[0]).status, 404)
        const scoped = await connect(workspaceKey, 'workspace-code-mcp')
        const keyDenied = await call(
          scoped,
          'execute_write_code',
          { code: codeCall(executeInput) },
          true
        )
        assert.equal(record(keyDenied.error).code, 'FORBIDDEN')
        assert.equal(
          record(record(keyDenied.error).details).code,
          'WORKSPACE_KEY_OPERATION_NOT_PERMITTED'
        )
        assert(Array.isArray(keyDenied.calls) && keyDenied.calls.length === 1)
        assert.equal(record(keyDenied.calls[0]).status, 403)
        assert.equal(fixtureRequests, before + 2)
        scopeEvidence.codeDenials = { foreignWorkspace: 404, workspaceKey: 403 }
      })

      await check(
        'personal authority spans another granted workspace and observes grant removal',
        async () => {
          const permissionId = generateId()
          const peer = {
            ...executeInput,
            body: { ...executeInput.body, workspaceId: foreignWorkspaceId },
          }
          try {
            await database`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
            values (${permissionId}, ${ownerId}, 'workspace', ${foreignWorkspaceId}, 'write')`
            const directResult = await direct(personalKey, TOOL_PATH, peer.body)
            assert.equal(directResult.status, 200)
            assert.equal(record(directResult.body.data).status, 'succeeded')
            const codeResult = await call(client, 'execute_write_code', { code: codeCall(peer) })
            assert.equal(record(record(codeResult.result).data).status, 'succeeded')
            assert.equal(fixtureRequests, before + 4)
            await database`update permissions set permission_type = 'read' where id = ${permissionId}`
            const readOnly = await direct(personalKey, TOOL_PATH, peer.body)
            assert.equal(readOnly.status, 403)
            assert.equal(record(readOnly.body.error).code, 'FORBIDDEN')
            assert.equal(
              record(record(readOnly.body.error).details).code,
              'INSUFFICIENT_WORKSPACE_ROLE'
            )
            const readCode = await call(
              client,
              'execute_write_code',
              { code: codeCall(peer) },
              true
            )
            assert.equal(record(readCode.error).code, 'FORBIDDEN')
            assert.equal(record(record(readCode.error).details).code, 'INSUFFICIENT_WORKSPACE_ROLE')
            assert.equal(fixtureRequests, before + 4)
          } finally {
            await database`delete from permissions where id = ${permissionId}`
          }
          const directDenied = await direct(personalKey, TOOL_PATH, peer.body)
          assert.equal(directDenied.status, 404)
          assert.equal(record(directDenied.body.error).code, 'NOT_FOUND')
          const codeDenied = await call(
            client,
            'execute_write_code',
            { code: codeCall(peer) },
            true
          )
          assert.equal(record(codeDenied.error).code, 'NOT_FOUND')
          assert.equal(fixtureRequests, before + 4)
          scopeEvidence.peerWorkspace = {
            granted: 200,
            downgraded: 403,
            codeDowngraded: 'INSUFFICIENT_WORKSPACE_ROLE',
            removed: 404,
            codeRemoved: 'NOT_FOUND',
          }
        }
      )

      await check('expired credential blocks the next HTTP and generic code request', async () => {
        try {
          await database`update api_key set expires_at = '2000-01-01' where id = ${personalKeyId}`
          const http = await direct(personalKey, TOOL_PATH, executeInput.body)
          assert.equal(http.status, 401)
          assert.equal(record(http.body.error).code, 'UNAUTHORIZED')
          const response = await recordingFetch('expired-code-mcp')(new URL('/api/mcp', origin), {
            method: 'POST',
            headers: {
              'x-api-key': personalKey,
              accept: 'application/json, text/event-stream',
              'content-type': 'application/json',
              'mcp-protocol-version': '2025-03-26',
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 98,
              method: 'tools/call',
              params: {
                name: 'execute_write_code',
                arguments: { code: codeCall(executeInput) },
              },
            }),
          })
          assert.equal(response.status, 401)
          await response.body?.cancel()
          assert.equal(fixtureRequests, before + 4)
          scopeEvidence.expiredCredential = { direct: 401, code: 401 }
        } finally {
          await database`update api_key set expires_at = null where id = ${personalKeyId}`
        }
      })
    }

    if (modelMode) {
      await check(
        'selected-tool model round trip validates before MCP and returns the fixture result',
        async () => {
          assert(publishedParams)
          let executions = 0
          const roundTripEvidence: Record<string, unknown> = {}
          evidence.modelRoundTrip = roundTripEvidence
          await runMcpModelRoundTrip({
            evidence: roundTripEvidence,
            endpoint: required('MCP_TOOLING_E2E_MODEL_URL'),
            model: required('MCP_TOOLING_E2E_MODEL'),
            fixtureUrl: `${fixtureOrigin}/ok`,
            expected,
            publishedParams,
            signal: interrupted.signal,
            executionCount: () => executions,
            invoke: async (input) => {
              executions++
              return call(client, executeTool, {
                operation: 'executeTool',
                params: executeInput.params,
                body: { ...executeInput.body, input },
              })
            },
          })
          assert.equal(fixtureRequests, 5)
          evidence.fixtureRequests = fixtureRequests
        }
      )
    }

    if (process.env.MCP_TOOLING_E2E_FORCE_FAILURE === 'true') {
      await check('forced failure report control', async () => {
        assert.fail('Private failure diagnostics must not be published')
      })
    }

    await check(
      'delete both temporary credentials and require immediate MCP/direct rejection',
      async () => {
        await database`delete from api_key where id in (${personalKeyId}, ${workspaceKeyId})`
        credentialsRemoved = true
        for (const key of [personalKey, workspaceKey]) {
          const http = await direct(key, `/api/v2/tools?workspaceId=${workspaceId}&limit=1`)
          assert.equal(http.status, 401)
          assert.equal(record(http.body.error).code, 'UNAUTHORIZED')
          const response = await recordingFetch('revoked-mcp')(new URL('/api/mcp', origin), {
            method: 'POST',
            headers: {
              'x-api-key': key,
              accept: 'application/json, text/event-stream',
              'content-type': 'application/json',
              'mcp-protocol-version': '2025-03-26',
            },
            body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/list', params: {} }),
          })
          assert.equal(response.status, 401)
          await response.body?.cancel()
        }
        evidence.revocation = {
          personal: 401,
          workspace: 401,
          immediate: true,
          method: 'delete disposable api_key rows',
        }
      }
    )
  } finally {
    evidence.fixtureRequests = fixtureRequests
    for (const client of clients)
      await client.close().catch(() => {
        process.exitCode = 1
        checks.push({ name: 'close MCP client', status: 'failed', durationMs: 0 })
      })
    fixture.closeAllConnections()
    if (fixture.listening) await new Promise<void>((done) => fixture.close(() => done()))
    try {
      if (sql && seeded) {
        const database = sql
        await check('remove disposable identities, workspaces and credentials', async () => {
          await database.begin(async (tx) => {
            await tx`delete from api_key where id in (${personalKeyId}, ${workspaceKeyId})`
            await tx`delete from workspace where id in (${workspaceId}, ${foreignWorkspaceId})`
            await tx`delete from project where id in (${workspaceId}, ${foreignWorkspaceId})`
            await tx`delete from "user" where id in (${ownerId}, ${foreignOwnerId})`
          })
          const [remaining] = await database`
            select
              (select count(*)::int from api_key where id in (${personalKeyId}, ${workspaceKeyId})) as keys,
              (select count(*)::int from workspace where id in (${workspaceId}, ${foreignWorkspaceId})) as workspaces,
              (select count(*)::int from project where id in (${workspaceId}, ${foreignWorkspaceId})) as projects,
              (select count(*)::int from "user" where id in (${ownerId}, ${foreignOwnerId})) as users`
          assert.deepEqual(remaining, { keys: 0, workspaces: 0, projects: 0, users: 0 })
          evidence.cleanup = remaining
          credentialsRemoved = true
        })
      }
    } finally {
      try {
        await sql?.end({ timeout: 5 })
      } catch {
        process.exitCode = 1
        checks.push({ name: 'close database connection', status: 'failed', durationMs: 0 })
      } finally {
        process.off('SIGINT', stop)
        process.off('SIGTERM', stop)
        try {
          await report.writeFile(
            `${JSON.stringify({ suite: scopeMode ? 'P3 MCP scope decision' : modelMode ? 'P2 MCP model round trip' : 'P1 MCP tooling', startedAt, finishedAt: new Date().toISOString(), checks, exchanges, evidence, credentialsRemoved, passed: checks.length === (scopeMode ? 17 : modelMode ? 11 : 10) && checks.every((value) => value.status === 'passed') && credentialsRemoved && !interrupted.signal.aborted }, null, 2)}\n`
          )
        } finally {
          await report.close()
        }
      }
    }
  }
}

main().catch(() => {
  process.exitCode = 1
  logger.error('MCP tooling probe failed; inspect the redacted check report, not raw credentials')
})
