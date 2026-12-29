import { createLogger } from '@sim/logger'
import { interruptibleSleep } from '@sim/utils/helpers'
import { resolveEmbeddedCliCommand } from 'sim/embed'
import {
  v2AddWorkspaceFilesToKnowledgeBaseContract,
  v2KnowledgeDocumentSchema,
} from '@/lib/api/contracts/v2/knowledge'
import { observeContentOutsideModel } from '@/lib/core/application'
import { tryParseJson } from '@/lib/core/utils/stream-limits'
import {
  listKnowledgeDocumentsAfter,
  MAX_DOCUMENTS_PAGE_AFTER,
} from '@/lib/knowledge/application/documents'
import { createCopilotChatKnowledgePrincipal } from '@/lib/mothership/application/execute-knowledge-use-case'
import { runHoldsGrants } from '@/lib/mothership/auth/run-authority'
import { isToolAllowed } from '@/lib/mothership/chat/policy'
import { AgentCliCliInvocation } from '@/lib/mothership/generated/agent-cli'
import { localCliResults } from '@/lib/mothership/local/effects'
import type {
  ExecutionContext,
  OrchestratorOptions,
  StreamingContext,
} from '@/lib/mothership/request/types'

const logger = createLogger('LocalKnowledgeIndexing')
/** Allow one minute for the outbox sweep plus indexing, shared by every read in this turn. */
const INDEXING_WAIT_MS = 75_000
const POLL_INTERVAL_MS = 3_000
const uploadedDocument = v2KnowledgeDocumentSchema
  .pick({ knowledgeBaseId: true, id: true, processingStatus: true })
  .strip()

function isIndexing({ processingStatus }: { processingStatus: string }) {
  return processingStatus === 'pending' || processingStatus === 'processing'
}

function readTargets(params: Record<string, unknown>): { bases: string[]; documentId?: string } {
  const args = AgentCliCliInvocation.shape.argv.safeParse(params.args)
  if (!args.success || args.data[0] !== 'knowledge') return { bases: [] }
  const argv = args.data
  switch (resolveEmbeddedCliCommand(argv)?.path.join(' ')) {
    case 'knowledge documents list':
      return { bases: [argv[3]] }
    case 'knowledge documents get':
    case 'knowledge chunks list':
      return { bases: [argv[3]], documentId: argv[4] }
    case 'knowledge search':
      return {
        bases: argv.flatMap((arg, i) => {
          if (argv[i - 1] === '--kb') return [arg]
          return arg.startsWith('--kb=') ? [arg.slice(5)] : []
        }),
      }
    default:
      return { bases: [] }
  }
}

/** Wait only for this turn's confirmed ingests, immediately before a dependent CLI read. */
export function createLocalKnowledgeIndexing(
  context: StreamingContext,
  execution: ExecutionContext
) {
  const pending = new Map<string, Set<string>>()
  let remainingMs = INDEXING_WAIT_MS

  function queue(base: string, id: string) {
    const ids = pending.get(base) ?? new Set<string>()
    ids.add(id)
    pending.set(base, ids)
  }

  function observe(results: readonly { callId: string; success: boolean; data: unknown }[]) {
    for (const { name, output } of localCliResults(results, context)) {
      if (output.exitCode !== 0) continue
      if (name === 'cli_knowledge_from_workspace_files_create') {
        const result =
          v2AddWorkspaceFilesToKnowledgeBaseContract.response.schema.shape.data.safeParse(
            tryParseJson(output.stdout)
          )
        if (!result.success) continue
        for (const { documentId } of result.data.added)
          queue(result.data.knowledgeBaseId, documentId)
      } else if (name === 'cli_knowledge_documents_upload') {
        const result = uploadedDocument.safeParse(tryParseJson(output.stdout))
        if (result.success && isIndexing(result.data)) {
          queue(result.data.knowledgeBaseId, result.data.id)
        }
      }
    }
  }

  async function waitForRead(
    params: Record<string, unknown>,
    options: Pick<OrchestratorOptions, 'abortSignal' | 'assertControllerOwnership'>
  ) {
    const { workspaceId, userId, chatId } = execution
    if (!workspaceId || !pending.size || remainingMs <= 0 || options.abortSignal?.aborted) return
    const { bases, documentId } = readTargets(params)
    for (const knowledgeBaseId of bases) {
      const ids = pending.get(knowledgeBaseId)
      if (!ids || (documentId && !ids.has(documentId))) continue
      const documentIds = documentId ? [documentId] : [...ids]
      if (documentId) ids.delete(documentId)
      if (!documentId || !ids.size) pending.delete(knowledgeBaseId)
      if (documentIds.length > MAX_DOCUMENTS_PAGE_AFTER) continue

      const started = Date.now()
      const stop = new AbortController()
      const signal = options.abortSignal
        ? AbortSignal.any([options.abortSignal, stop.signal])
        : stop.signal
      const deadline = interruptibleSleep(remainingMs, signal).then(() => stop.abort())
      try {
        if (!(await Promise.race([deadline, isToolAllowed('sim_cli', execution)]))) return
        const principal = createCopilotChatKnowledgePrincipal({
          userId,
          userIsActing: runHoldsGrants(execution),
          workspaceId,
          chatId,
        })
        while (!signal.aborted) {
          await Promise.race([deadline, options.assertControllerOwnership?.()])
          if (signal.aborted) return
          // Only the processing state controls this delay; the real CLI read owns model delivery.
          const status = observeContentOutsideModel(() =>
            listKnowledgeDocumentsAfter.execute({
              principal,
              input: {
                knowledgeBaseId,
                assertedWorkspaceId: workspaceId,
                documentIds,
                limit: documentIds.length,
                after: null,
              },
            })
          ).catch((error: unknown) => {
            logger.warn('Could not check local indexing status', { knowledgeBaseId, error })
          })
          const page = await Promise.race([deadline, status])
          if (!page) return
          if (!page.documents.some(isIndexing)) break
          await interruptibleSleep(POLL_INTERVAL_MS, signal)
        }
      } finally {
        stop.abort()
        remainingMs -= Date.now() - started
      }
      if (remainingMs <= 0 || options.abortSignal?.aborted) return
    }
  }

  return { observe, waitForRead }
}
