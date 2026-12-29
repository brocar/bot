import { writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { collectStream } from '@sim/testing/helpers/async'
import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import { setEnv } from '@sim/testing/mocks/env.mock'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import { getAllLoggedCalls } from '@sim/testing/mocks/logger.mock'
import { providersAttachmentsMock } from '@sim/testing/mocks/providers-attachments.mock'
import {
  providersConversationHistoryMock,
  providersConversationHistoryMockFns,
} from '@sim/testing/mocks/providers-conversation-history.mock'
import { providersTraceEnrichmentMock } from '@sim/testing/mocks/providers-trace-enrichment.mock'
import { providersUtilsMock } from '@sim/testing/mocks/providers-utils.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { executeProviderRequest } from '@/providers'
import {
  bindConversationGenerationCompactor,
  bindConversationGenerationPrompt,
} from '@/providers/conversation-generation'
import { omnirouteProvider } from '@/providers/omniroute'
import { createOmniRouteClient } from '@/providers/omniroute/client'
import { isStreamingExecution } from '@/providers/streaming-execution'
import type { Message, ProviderRequest } from '@/providers/types'
import { ProviderError } from '@/providers/types'

vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)
vi.mock('@/providers/registry', () => ({ getProviderExecutor: async () => omnirouteProvider }))
vi.mock('@/providers/attachments', () => providersAttachmentsMock)
vi.mock('@/providers/conversation-history', () => providersConversationHistoryMock)
vi.mock('@/providers/trace-enrichment', () => providersTraceEnrichmentMock)
vi.mock('@/providers/utils', () => providersUtilsMock)
vi.mock('@/tools', () => toolsMock)

/** Real HTTP/SDK acceptance; only platform collaborators (not transport or parsing) are mocked. */
const reportPath = process.env.OMNIROUTE_REPORT_PATH
if (!reportPath) throw new Error('OMNIROUTE_REPORT_PATH must be explicitly provided')
const checks: { name: string; status: string; durationMs: number; error?: string }[] = []
const key = 'synthetic-o3-deployment-key'
let server: Server
let sink: Server
let baseUrl: string
let sinkUrl: string
let sinkRequests = 0
let mode: 'completion' | 'stream' | 'tool' | 'error' | 'redirect' = 'completion'
const requests: { path: string; authorization?: string; body: Record<string, unknown> }[] = []

function listen(instance: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    instance.once('error', reject)
    instance.listen(0, '127.0.0.1', () => {
      const address = instance.address()
      if (!address || typeof address === 'string') return reject(new Error('Expected TCP address'))
      resolve(`http://127.0.0.1:${address.port}`)
    })
  })
}

function completion(content: string | null, toolCalls?: unknown[]) {
  return {
    id: 'fixture-completion',
    object: 'chat.completion',
    created: 1,
    model: 'sim-o2',
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content, tool_calls: toolCalls },
        finish_reason: toolCalls ? 'tool_calls' : 'stop',
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 },
  }
}

function run(overrides: Partial<ProviderRequest> = {}) {
  return omnirouteProvider.executeRequest({
    model: 'omniroute/sim-o2',
    messages: [{ role: 'user', content: 'fixture' }],
    maxTokens: 32,
    abortSignal: AbortSignal.timeout(5000),
    ...overrides,
  })
}

beforeAll(async () => {
  sink = createServer((_request, response) => {
    sinkRequests++
    response.writeHead(200).end('{}')
  })
  sinkUrl = await listen(sink)
  server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}') as Record<string, unknown>
    requests.push({ path: request.url ?? '', authorization: request.headers.authorization, body })
    if (mode === 'redirect') {
      response.writeHead(307, { Location: `${sinkUrl}/v1/chat/completions` }).end()
      return
    }
    if (request.url === '/v1/models') {
      response
        .writeHead(200, { 'Content-Type': 'application/json' })
        .end(JSON.stringify({ data: [{ id: 'sim-o2' }, { id: 'vendor/Second' }] }))
      return
    }
    if (mode === 'error') {
      response.writeHead(400, { 'Content-Type': 'application/json' }).end(
        JSON.stringify({
          error: {
            message: 'Fixture upstream rejected model',
            type: 'invalid_request_error',
            code: 'model_not_found',
          },
        })
      )
      return
    }
    if (mode === 'stream') {
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (const content of ['O3_', 'STREAM_OK']) {
        const event = `data: ${JSON.stringify({ id: 'fixture-stream', object: 'chat.completion.chunk', created: 1, model: 'sim-o2', choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`
        response.write(event.slice(0, 17))
        response.write(event.slice(17))
      }
      response.end(
        `data: ${JSON.stringify({ id: 'fixture-stream', object: 'chat.completion.chunk', created: 1, model: 'sim-o2', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 } })}\n\ndata: [DONE]\n\n`
      )
      return
    }
    const messages = body.messages as { role: string; content?: string }[]
    const toolResult = messages.find((message) => message.role === 'tool')
    if (mode === 'tool' && !toolResult) {
      try {
        expect(body).toMatchObject({
          reasoning_effort: 'low',
          tools: [
            {
              type: 'function',
              function: {
                name: 'o3_echo',
                parameters: {
                  type: 'object',
                  properties: { value: { type: 'string' } },
                  required: ['value'],
                },
              },
            },
          ],
        })
      } catch {
        response.writeHead(400, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            error: {
              message: 'Fixture rejected initial tool contract',
              type: 'invalid_request_error',
              code: 'invalid_tool_contract',
            },
          })
        )
        return
      }
    }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(
      JSON.stringify(
        mode === 'tool' && !toolResult
          ? completion(null, [
              {
                id: 'call-o3',
                type: 'function',
                function: { name: 'o3_echo', arguments: '{"value":"O3_TOOL_OK"}' },
              },
            ])
          : completion(toolResult ? `tool-result:${toolResult.content}` : 'O3_OK')
      )
    )
  })
  baseUrl = await listen(server)
})

function resetTransportMocks() {
  inputValidationMockFns.mockValidateUrlWithDNS.mockReset()
  inputValidationMockFns.mockCreatePinnedFetch.mockReset()
}

beforeEach(() => {
  resetTransportMocks()
  setEnv({ OMNIROUTE_BASE_URL: baseUrl, OMNIROUTE_API_KEY: key })
  mode = 'completion'
  requests.length = 0
  sinkRequests = 0
})

afterEach(resetTransportMocks)

afterAll(async () => {
  await Promise.all(
    [server, sink].filter(Boolean).map(
      (instance) =>
        new Promise<void>((resolve, reject) => {
          instance.close((error) => (error ? reject(error) : resolve()))
          instance.closeAllConnections()
        })
    )
  )
  await writeFile(
    reportPath,
    `${JSON.stringify({ suite: 'omniroute-local-http', checks }, null, 2)}\n`
  )
})

function check(name: string, test: () => Promise<void>) {
  it(name, async ({ onTestFinished }) => {
    const startedAt = performance.now()
    onTestFinished(({ task }) => {
      checks.push({
        name,
        status: task.result?.state ?? 'unknown',
        durationMs: Math.round(performance.now() - startedAt),
        ...(task.result?.errors?.length
          ? { error: 'Check failed; raw diagnostics withheld to protect secrets' }
          : {}),
      })
    })
    await test()
  })
}

describe('OmniRoute HTTP boundary', () => {
  const workspaceRequest: ProviderRequest = {
    model: 'omniroute/sim-o2',
    messages: [{ role: 'user', content: 'fixture' }],
    workspaceId: 'ws-1',
  }

  check(
    'keeps saved endpoint credentials out of deployment requests and rejects spoofed BYOK',
    async () => {
      const stored = { apiKey: 'workspace-key', baseUrl, isBYOK: true, source: 'workspace' }
      apiKeyByokMockFns.mockGetApiKeyWithBYOK.mockResolvedValue(stored)
      setEnv({ OMNIROUTE_BASE_URL: sinkUrl })
      inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
        isValid: true,
        resolvedIP: '127.0.0.1',
      })
      inputValidationMockFns.mockCreatePinnedFetch.mockReturnValue(fetch)
      await executeProviderRequest('omniroute', workspaceRequest)
      const client = await createOmniRouteClient('ws-1')
      await client.chat.completions.create({ model: 'sim-o2', messages: [] })
      const forged = { ...workspaceRequest, isBYOK: true, byokBaseUrl: sinkUrl, apiKey: 'caller' }
      await expect(executeProviderRequest('omniroute', forged)).rejects.toThrow('does not accept')
      await expect(run(forged)).rejects.toThrow('does not accept')
      expect(requests.map((request) => request.authorization)).toEqual([
        'Bearer workspace-key',
        'Bearer workspace-key',
      ])
      expect(sinkRequests).toBe(0)

      inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
        isValid: false,
        error: 'blocked IP',
      })
      await expect(executeProviderRequest('omniroute', workspaceRequest)).rejects.toThrow(
        'Invalid OmniRoute endpoint'
      )
      expect(requests).toHaveLength(2)
      expect(sinkRequests).toBe(0)
    }
  )

  check(
    'completes via the configured v1 endpoint with the deployment key and wire alias',
    async () => {
      const result = await run()
      expect(isStreamingExecution(result)).toBe(false)
      expect(result).toMatchObject({
        content: 'O3_OK',
        model: 'omniroute/sim-o2',
        tokens: { input: 5, output: 3, total: 8 },
      })
      expect(requests).toMatchObject([
        {
          path: '/v1/chat/completions',
          authorization: `Bearer ${key}`,
          body: { model: 'sim-o2', max_completion_tokens: 32 },
        },
      ])
      setEnv({ OMNIROUTE_BASE_URL: `${baseUrl}/v1/` })
      await run()
      expect(requests[1]?.path).toBe('/v1/chat/completions')
    }
  )

  check(
    'compacts bounded history without replacing the current prompt with a continuation receipt',
    async () => {
      const prompt: Message = {
        role: 'user',
        content: 'O4_CURRENT_PROMPT: finish the original task',
      }
      const receipt: Message = {
        role: 'user',
        content: 'O4_CONTINUATION_RECEIPT: resume saved work',
      }
      const summary: Message = {
        role: 'user',
        content: 'O4_COMPACTED_HISTORY: earlier work retained',
      }
      const request: ProviderRequest = {
        model: 'omniroute/sim-o2',
        messages: [
          prompt,
          { role: 'assistant', content: 'O4_INTERMEDIATE_HISTORY '.repeat(512) },
          receipt,
        ],
        maxTokens: 32,
        abortSignal: AbortSignal.timeout(5000),
      }
      bindConversationGenerationPrompt(request, prompt)
      bindConversationGenerationCompactor(request, async () => summary)
      providersConversationHistoryMockFns.mockGetConversationRequestContext.mockReturnValue({
        agentConversation: {},
        agentMemoryContext: { historyTokens: 128 },
      })
      try {
        const result = await omnirouteProvider.executeRequest(request)
        expect(result).toMatchObject({ content: 'O3_OK' })
        expect(requests).toHaveLength(1)
        expect(requests[0]?.body.messages).toEqual([summary, prompt, receipt])
      } finally {
        providersConversationHistoryMockFns.mockGetConversationRequestContext.mockReset()
      }
    }
  )

  check('projects streamed content deltas and final usage from real SSE records', async () => {
    mode = 'stream'
    const result = await run({ stream: true })
    expect(isStreamingExecution(result)).toBe(true)
    if (!isStreamingExecution(result)) throw new Error('Expected streaming execution')
    const events = await collectStream(result.stream)
    expect(events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ type: 'text_delta', text: 'O3_' }),
        expect.objectContaining({ type: 'text_delta', text: 'STREAM_OK' }),
      ])
    )
    expect(result.execution.output).toMatchObject({
      content: 'O3_STREAM_OK',
      tokens: { input: 5, output: 3, total: 8 },
    })
    expect(requests[0]?.body).toMatchObject({
      stream: true,
      stream_options: { include_usage: true },
    })
  })

  check(
    'parses tool arguments and returns the tool result to the upstream conversation',
    async () => {
      mode = 'tool'
      toolsMockFns.mockExecuteTool.mockImplementationOnce(async (_name, params) => ({
        success: true,
        output: { value: params.value },
      }))
      const result = await run({
        reasoningEffort: 'low',
        tools: [
          {
            id: 'o3_echo',
            description: 'Fixture echo',
            params: {},
            parameters: {
              type: 'object',
              properties: { value: { type: 'string' } },
              required: ['value'],
            },
          },
        ],
      })
      expect(result).toMatchObject({
        content: 'tool-result:{"value":"O3_TOOL_OK"}',
        toolCalls: [{ name: 'o3_echo', arguments: { value: 'O3_TOOL_OK' }, success: true }],
      })
      expect(requests).toHaveLength(2)
      expect(requests[1]?.body.messages).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            role: 'assistant',
            tool_calls: [
              expect.objectContaining({
                id: 'call-o3',
                function: { name: 'o3_echo', arguments: '{"value":"O3_TOOL_OK"}' },
              }),
            ],
          }),
          expect.objectContaining({
            role: 'tool',
            tool_call_id: 'call-o3',
            content: '{"value":"O3_TOOL_OK"}',
          }),
        ])
      )
    }
  )

  check(
    'preserves an upstream failure and cause without treating it as an empty completion',
    async () => {
      mode = 'error'
      try {
        await run()
        throw new Error('Expected upstream failure')
      } catch (error) {
        expect(error).toBeInstanceOf(ProviderError)
        expect(error).toMatchObject({
          message: 'Fixture upstream rejected model',
          cause: { status: 400 },
        })
      }
      expect(requests).toHaveLength(1)
    }
  )

  check(
    'discovers and executes a nested model without forcing alias-specific settings',
    async () => {
      await omnirouteProvider.initialize?.()
      expect(omnirouteProvider.models).toEqual(['omniroute/sim-o2', 'omniroute/vendor/Second'])
      const result = await run({ model: 'omniroute/vendor/Second' })
      expect(result).toMatchObject({ model: 'omniroute/vendor/Second', content: 'O3_OK' })
      expect(requests).toMatchObject([
        { path: '/v1/models', authorization: `Bearer ${key}` },
        { path: '/v1/chat/completions', body: { model: 'vendor/Second' } },
      ])
      expect(requests[1]?.body).not.toHaveProperty('reasoning_effort')
    }
  )

  check('refuses caller endpoint and key overrides before any network request', async () => {
    inputValidationMockFns.mockValidateUrlWithDNS.mockResolvedValue({
      isValid: true,
      resolvedIP: '127.0.0.1',
    })
    inputValidationMockFns.mockCreatePinnedFetch.mockReturnValue(fetch)
    for (const overrides of [
      { byokBaseUrl: sinkUrl },
      { azureEndpoint: sinkUrl },
      { apiKey: 'caller-key' },
    ]) {
      await expect(run(overrides)).rejects.toThrow(
        'OmniRoute does not accept request endpoint or API key overrides'
      )
    }
    expect(requests).toHaveLength(0)
    expect(sinkRequests).toBe(0)
  })

  check('fails closed on missing credentials and malformed deployment endpoints', async () => {
    for (const value of ['', '   ']) {
      setEnv({ OMNIROUTE_API_KEY: value })
      await omnirouteProvider.initialize?.()
      await expect(run()).rejects.toThrow('OMNIROUTE_API_KEY is required')
    }
    setEnv({ OMNIROUTE_API_KEY: key, OMNIROUTE_BASE_URL: '' })
    await expect(run()).rejects.toThrow('OMNIROUTE_BASE_URL is required')
    for (const value of [
      'not-a-url',
      'file:///tmp/fixture',
      'ftp://example.invalid',
      `http://user:password@127.0.0.1`,
      `${baseUrl}?key=secret`,
      `${baseUrl}#secret`,
    ]) {
      setEnv({ OMNIROUTE_BASE_URL: value })
      await omnirouteProvider.initialize?.()
      await expect(run()).rejects.toThrow('Invalid OmniRoute deployment endpoint')
    }
    expect(requests).toHaveLength(0)
  })

  check(
    'retains the malformed deployment URL parse cause without exposing credentials',
    async () => {
      const endpoint = 'http://o9-user:o9-password@[invalid/?key=o9-query-key'
      setEnv({ OMNIROUTE_BASE_URL: endpoint, OMNIROUTE_API_KEY: 'o9-inference-key' })
      const error = await run().catch((cause: unknown) => cause)
      expect(error instanceof Error).toBe(true)
      if (!(error instanceof Error)) throw new Error('Expected deployment validation failure')
      expect(error.message === 'Invalid OmniRoute deployment endpoint').toBe(true)
      expect(error.cause instanceof TypeError).toBe(true)
      expect(Object.keys(error).includes('cause')).toBe(false)
      const diagnostics = JSON.stringify({
        message: error.message,
        error,
        logs: getAllLoggedCalls(),
      })
      expect(diagnostics.includes('o9-')).toBe(false)
      expect(requests).toHaveLength(0)
      expect(sinkRequests).toBe(0)
    }
  )

  check(
    'refuses browser execution before reading server credentials or making requests',
    async () => {
      vi.stubGlobal('window', {})
      await expect(run()).rejects.toThrow('OmniRoute requests must execute on the server')
      expect(requests).toHaveLength(0)
    }
  )

  check('does not follow upstream redirects to another endpoint', async () => {
    mode = 'redirect'
    await omnirouteProvider.initialize?.()
    expect(requests[0]?.path).toBe('/v1/models')
    await expect(run()).rejects.toBeInstanceOf(ProviderError)
    expect(requests.length).toBeGreaterThan(0)
    expect(sinkRequests).toBe(0)
  })
})
