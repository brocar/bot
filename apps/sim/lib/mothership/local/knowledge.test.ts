import { createDeferred } from '@sim/testing/helpers/deferred'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { listKnowledgeDocumentsAfter } from '@/lib/knowledge/application/documents'
import { translateCli } from '@/lib/mothership/local/cli'
import { createLocalKnowledgeIndexing } from '@/lib/mothership/local/knowledge'
import { createStreamingContext } from '@/lib/mothership/request/context/request-context'

function turn() {
  vi.useFakeTimers()
  const context = createStreamingContext()
  const indexing = createLocalKnowledgeIndexing(context, {
    userId: 'user',
    chatId: 'chat',
    chatPolicy: null,
    workspaceId: 'workspace',
    workflowId: '',
  })
  context.toolCalls.set('ingest', {
    id: 'ingest',
    execName: 'sim_cli',
    name: 'cli_knowledge_from_workspace_files_create',
    status: 'success',
  })
  const stdout = JSON.stringify({
    knowledgeBaseId: 'base',
    added: [{ documentId: 'doc', filename: 'a.txt', mimeType: 'text/plain', fileSize: 1 }],
    failed: ['unreadable'],
  })
  indexing.observe([{ callId: 'ingest', success: true, data: { stdout, exitCode: 0 } }])
  return indexing
}

const search = (id: string) =>
  translateCli({ args: ['knowledge', 'search', '--kb', id, '--query', 'base'] }).params

describe('local knowledge indexing', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('delays only the dependent search until the queued document reaches a terminal state', async () => {
    const indexing = turn()
    const status = vi.mocked(vi.spyOn(listKnowledgeDocumentsAfter, 'execute'), {
      partial: true,
      deep: true,
    })
    status.mockResolvedValueOnce({ documents: [{ id: 'doc', processingStatus: 'processing' }] })
    status.mockResolvedValueOnce({ documents: [{ id: 'doc', processingStatus: 'completed' }] })
    const released: string[] = []
    const read = async (id: string) => {
      await indexing.waitForRead(search(id), {})
      released.push(id)
    }
    await read('other')
    const dependent = read('base')
    await vi.advanceTimersByTimeAsync(2_999)
    expect(released).toEqual(['other'])
    await vi.advanceTimersByTimeAsync(1)
    await dependent
    expect(released).toEqual(['other', 'base'])
    expect(status.mock.calls.map(([{ input }]) => input.documentIds)).toEqual([['doc'], ['doc']])
  })

  it.each(['stop', 'deadline'])(
    'releases a stalled status read on %s and clears its timer',
    async (reason) => {
      const indexing = turn()
      const controller = new AbortController()
      const started = createDeferred<void>()
      vi.spyOn(listKnowledgeDocumentsAfter, 'execute').mockImplementation(() => {
        started.resolve()
        return createDeferred<never>().promise
      })
      const wait = indexing.waitForRead(search('base'), { abortSignal: controller.signal })
      await started.promise
      if (reason === 'stop') controller.abort()
      else {
        await vi.advanceTimersByTimeAsync(60_000)
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(15_000)
      }
      await wait
      expect(vi.getTimerCount()).toBe(0)
    }
  )
})
