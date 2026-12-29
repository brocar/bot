import {
  mothershipAsyncRunsMock,
  mothershipAsyncRunsMockFns,
} from '@sim/testing/mocks/mothership-async-runs.mock'
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions'
import { describe, expect, it, vi } from 'vitest'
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

  it.each([{ status: 'running' }, { runId: 'another-run' }])(
    'refuses to infer from a disputed receipt %o even with a success event',
    async (changes) => {
      readReceipts.mockResolvedValueOnce([{ ...receipt, ...changes }])
      await expect(recover(session, call, checkpoint, result)).rejects.toThrow('unconfirmed')
    }
  )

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
