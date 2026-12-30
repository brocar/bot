import {
  mothershipAsyncRunsMock,
  mothershipAsyncRunsMockFns,
} from '@sim/testing/mocks/mothership-async-runs.mock'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { describe, expect, it, vi } from 'vitest'
import { translateCli } from '@/lib/mothership/local/cli'
import { recoverLocalTurn } from '@/lib/mothership/local/recovery'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'
import { restoreStreamingContext } from '@/lib/mothership/request/context/restore'
import type { StreamEvent } from '@/lib/mothership/request/types'

vi.mock('@/lib/mothership/async-runs/repository', () => mothershipAsyncRunsMock)
const readReceipts = mothershipAsyncRunsMockFns.mockGetAsyncToolCalls

const scope = { chatId: 'chat', executionId: 'execution', runId: 'run' }
const identity = {
  toolCallId: 'call',
  toolName: 'run_function',
  executor: 'sim',
  mode: 'async',
} as const
const session: StreamEvent = { type: 'session', payload: { kind: 'chat', chatId: scope.chatId } }
const call: StreamEvent = {
  type: 'tool',
  payload: {
    ...identity,
    phase: 'call',
    execName: 'run_function',
    arguments: { code: 'return 1' },
  },
}
const checkpoint: StreamEvent = {
  type: 'run',
  payload: {
    kind: 'checkpoint_pause',
    executionId: scope.executionId,
    runId: scope.runId,
    checkpointId: 'checkpoint',
    pendingToolCallIds: [identity.toolCallId],
  },
}
const result: StreamEvent = {
  type: 'tool',
  payload: { ...identity, phase: 'result', success: true, output: 'ui-only' },
}
const receipt = {
  ...identity,
  runId: scope.runId,
  executableName: 'run_function',
  status: 'completed',
  args: { code: 'return 1' },
  result: { data: 1 },
}

const approval: StreamEvent = {
  ...call,
  payload: { ...call.payload, status: 'awaiting_approval', ui: { simExecutable: true } },
}
const requested = {
  ...receipt,
  status: 'pending',
  permissionRequestedAt: new Date(),
  permissionDecision: null,
  executionAttempts: 0,
  result: { sealed: 'private' },
}
const execution = { ...scope, userId: 'user', workflowId: '', requestMode: 'agent' } as const

async function recover(...events: StreamEvent[]) {
  const context = createStreamingContext(scope)
  const messages: ChatCompletionMessageParam[] = []
  await restoreStreamingContext(events, context, execution)
  const recovery = await recoverLocalTurn(events, context, messages)
  return { context, messages, ...recovery }
}

describe('local checkpoint takeover', () => {
  it('distinguishes an interrupted first inference from missing replay or partial output', async () => {
    expect((await recover(session)).count).toBe(0)
    await expect(recover()).rejects.toThrow('replay')
    await expect(
      recover(session, {
        type: 'text',
        payload: { channel: 'assistant', text: 'partial', textOffset: 0 },
      })
    ).rejects.toThrow('partial')
  })

  it('does not restart inference if only a tool result survived', async () => {
    await expect(recover(session, result)).rejects.toThrow('replay')
  })

  it('does not re-open dispatch or expose UI-only output when a result beat the checkpoint', async () => {
    readReceipts.mockResolvedValueOnce([receipt])
    const { context, messages, count } = await recover(session, call, result, checkpoint)
    expect(count).toBe(1)
    expect(context.awaitingAsyncContinuation).toBeUndefined()
    expect(JSON.stringify(messages)).not.toContain('ui-only')
    expect(messages.at(-1)).toMatchObject({
      role: 'tool',
      content: JSON.stringify({ success: true, output: receipt.result }),
    })
  })

  it('recovers a committed result when the process died before publishing it', async () => {
    readReceipts.mockResolvedValueOnce([receipt])
    const { context, count } = await recover(session, call, checkpoint)
    expect(count).toBe(1)
    expect(context.toolCalls.get(identity.toolCallId)?.result).toEqual({
      success: true,
      output: receipt.result,
    })
  })

  it('does not let a different code tool replay opaque recovered effects', async () => {
    readReceipts.mockResolvedValueOnce([receipt])
    const { checkDispatch } = await recover(session, call, checkpoint)
    await expect(checkDispatch('run_code', { code: 'return 1' }, 'repeat')).resolves.toContain(
      'already completed'
    )
  })

  it('does not send a resumed write twice or continue past a lost result', async () => {
    readReceipts.mockResolvedValueOnce([receipt])
    const { checkDispatch, settle } = await recover(session, call, checkpoint)
    const next = translateCli({ args: ['knowledge', 'create', '--name', 'Products'] })
    await expect(checkDispatch(next.name, next.params, 'first')).resolves.toBeUndefined()
    await expect(checkDispatch(next.name, next.params, 'duplicate')).resolves.toContain('No action')
    expect(() => settle('first', false, { error: 'lost' })).toThrow(/confirm/i)
  })

  it.each([{ status: 'running' }, { runId: 'another-run' }])(
    'refuses to infer from a disputed receipt %o even with a success event',
    async (changes) => {
      readReceipts.mockResolvedValueOnce([{ ...receipt, ...changes }])
      await expect(recover(session, call, checkpoint, result)).rejects.toThrow('unconfirmed')
    }
  )

  it('continues distinct writes but fences another insert even with rewritten arguments', async () => {
    const insert = translateCli({
      args: ['tables', 'rows', 'create', 'tbl_1', '--data', '{"n":1}'],
    })
    const toolName = insert.displayName ?? insert.name
    const output = { exitCode: 0, stdout: '{"id":"row_1"}', stderr: '' }
    readReceipts.mockResolvedValueOnce([
      { ...receipt, toolName, executableName: insert.name, args: insert.params, result: output },
    ])
    const { messages, checkDispatch } = await recover(
      session,
      {
        ...call,
        payload: { ...call.payload, toolName, execName: insert.name, arguments: insert.params },
      },
      checkpoint
    )
    expect(JSON.stringify(messages)).toContain('row_1')
    const replay = messages[0]
    const action = replay.role === 'assistant' && replay.tool_calls?.[0]
    if (!action || action.type !== 'function') throw new Error('Missing replayed action')
    expect(translateCli(JSON.parse(action.function.arguments)).params).toEqual(insert.params)
    const next = translateCli({ args: ['knowledge', 'create', '--name', 'Products'] })
    const retry = translateCli({
      args: ['tables', 'rows', 'create', 'tbl_1', '--data', '{ "n": 1 }'],
    })
    await expect(checkDispatch(next.name, next.params, 'new')).resolves.toBeUndefined()
    await expect(checkDispatch(retry.name, retry.params, 'retry')).resolves.toContain(
      'already completed'
    )
  })

  it('does not mistake a still-running CLI job for a confirmed write', async () => {
    const run = translateCli({ args: ['workflows', 'run', 'wf-1'] })
    const toolName = run.displayName ?? run.name
    readReceipts.mockResolvedValueOnce([
      {
        ...receipt,
        toolName,
        executableName: run.name,
        args: run.params,
        result: { exitCode: 4, stdout: '{}' },
      },
      { ...requested, toolCallId: 'sibling' },
    ])
    await expect(
      recover(
        session,
        {
          ...call,
          payload: { ...call.payload, toolName, execName: run.name, arguments: run.params },
        },
        { ...approval, payload: { ...approval.payload, toolCallId: 'sibling' } },
        {
          ...checkpoint,
          payload: { ...checkpoint.payload, pendingToolCallIds: ['call', 'sibling'] },
        }
      )
    ).rejects.toThrow(/confirm/i)
  })

  it('requires confirmation rather than replaying a write that failed after dispatch', async () => {
    readReceipts.mockResolvedValueOnce([
      { ...receipt, status: 'failed', error: 'lost', result: { error: 'lost' } },
    ])
    await expect(recover(session, call, checkpoint)).rejects.toThrow(/confirm the remaining steps/i)
  })

  it('keeps an unanswered prompt parked despite a new auto-allow and cancels on Stop', async () => {
    readReceipts.mockResolvedValueOnce([requested])
    const { context, messages, reconnect } = await recover(session, approval, checkpoint)
    context.toolPermissions.autoAllowed.add(identity.toolName)
    const controller = new AbortController()
    const published: StreamEvent[] = []
    mothershipAsyncRunsMockFns.mockGetAsyncToolCall.mockResolvedValueOnce(requested)
    await reconnect?.(execution, {
      interactive: true,
      abortSignal: controller.signal,
      onEvent: (event) => {
        published.push(event)
      },
    })
    const pending = context.pendingToolPromises.get(identity.toolCallId)
    expect(context.awaitingAsyncContinuation).toMatchObject({
      checkpointId: 'checkpoint',
      pendingToolCallIds: ['call'],
    })
    expect(published).toEqual([])
    controller.abort()
    await pending
    expect(context.toolCalls.get(identity.toolCallId)?.status).toBe('cancelled')
    expect(JSON.stringify(messages)).not.toContain('private')
  })

  it('observes a durable decline that arrived while the controller was down without reopening the gate', async () => {
    readReceipts.mockResolvedValueOnce([{ ...requested, permissionDecision: 'skip' }])
    const { context, messages, readOnly } = await recover(session, approval, checkpoint)
    expect(context.awaitingAsyncContinuation).toBeUndefined()
    expect(context.toolCalls.get(identity.toolCallId)?.status).toBe('skipped')
    expect(JSON.stringify(messages)).not.toContain('private')
    expect(readOnly).toBe(true)
  })

  it.each([
    { permissionRequestedAt: null },
    { args: { code: 'return 2' } },
    { executionAttempts: 1 },
    { targetWorkspaceId: 'elsewhere' },
    { status: 'cancelled' },
    { executionRevokedAt: new Date() },
  ])('does not reconnect a disputed approval %o', async (changes) => {
    readReceipts.mockResolvedValueOnce([{ ...requested, ...changes }])
    await expect(recover(session, approval, checkpoint)).rejects.toThrow('unconfirmed')
  })

  it('does not revive a cancelled frame even if the durable row still looks pending', async () => {
    readReceipts.mockResolvedValueOnce([requested])
    await expect(
      recover(session, approval, checkpoint, {
        type: 'tool',
        payload: {
          ...identity,
          phase: 'result',
          status: 'cancelled',
          success: false,
          error: 'Stopped',
        },
      })
    ).rejects.toThrow('unconfirmed')
  })

  it('validates missing skill results before restoring a sibling approval', async () => {
    readReceipts.mockResolvedValueOnce([requested])
    const skill: StreamEvent = {
      type: 'tool',
      payload: {
        toolCallId: 'skill',
        toolName: 'load_skill',
        executor: 'go',
        mode: 'sync',
        phase: 'call',
      },
    }
    await expect(recover(session, skill, approval, checkpoint)).rejects.toThrow(
      'Incomplete local Chat tool result'
    )
  })

  it('rejects a hidden approval even if an old decision could be picked up', async () => {
    readReceipts.mockResolvedValueOnce([{ ...requested, permissionDecision: 'allow' }])
    await expect(
      recover(
        session,
        {
          ...approval,
          payload: { ...approval.payload, ui: { hidden: true } },
        },
        checkpoint
      )
    ).rejects.toThrow('unconfirmed')
  })

  it('does not infer from a batch interrupted before its checkpoint', async () => {
    await expect(recover(session, call)).rejects.toThrow('checkpoint')
  })
})
