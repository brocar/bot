'use client'

import { useEffect } from 'react'
import { isBrowserToolName } from '@sim/browser-protocol'
import {
  ChevronDown,
  Chip,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  ShieldCheck,
  toast,
  Tooltip,
} from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { truncate } from '@sim/utils/string'
import { useQueryClient } from '@tanstack/react-query'
import {
  ACTIVITY_ICON_SLOT_CLASS,
  ACTIVITY_ROW_CLASS,
  ActivityTextColumn,
} from '@/components/ui/activity-status'
import { requestJson } from '@/lib/api/client/request'
import type { ContractBodyInput } from '@/lib/api/contracts'
import { copilotToolPermissionContract } from '@/lib/api/contracts/copilot'
import { useChatSurface } from '@/app/workspace/[workspaceId]/home/components/chat-surface-context'
import { generalSettingsKeys } from '@/hooks/queries/current-user-data'
import { usePermissionConfig } from '@/hooks/use-permission-config'
import { useToolPermissionStore } from '@/stores/tool-permission/store'

const logger = createLogger('ToolPermissionCard')

const SUBMISSION_TIMEOUT_MS = 30_000

type Decision = ContractBodyInput<
  typeof copilotToolPermissionContract
>['decisions'][number]['decision']

interface ToolPermissionCardProps {
  toolCallId: string
  toolName: string
  /** The same human phrase the ordinary tool row would show, e.g. "Run bun test". */
  displayTitle: string
  params?: Record<string, unknown>
}

/**
 * A decision the server will never accept, however many times we resend it:
 * the tool call is unknown to it, or the permissions feature is off.
 */
function isGoneError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    (error as { status?: unknown }).status === 404
  )
}

/**
 * What the tool was asked to do, for the tooltip.
 *
 * Truncated hard: arguments can be arbitrarily large (a whole file body), and
 * this is a confirmation affordance, not an inspector.
 */
function argsPreview(params: Record<string, unknown> | undefined): string | undefined {
  if (!params || Object.keys(params).length === 0) return undefined
  try {
    const json = JSON.stringify(params, null, 2)
    return truncate(json, 600, '…')
  } catch {
    return undefined
  }
}

/**
 * The inline "Allow / Don't ask again / Skip" prompt for a gated tool call.
 *
 * Nothing runs until one of these is clicked: the Sim orchestrator is holding
 * the tool's result, and therefore the whole mothership turn, on the answer.
 * Rendered as a chip cluster on one row so a gated call reads as the same kind
 * of transcript line as every other tool, just one you have to answer.
 */
export function ToolPermissionCard({
  toolCallId,
  toolName,
  displayTitle,
  params,
}: ToolPermissionCardProps) {
  const queryClient = useQueryClient()
  const { isCapabilityAllowed } = usePermissionConfig()
  const { chatId } = useChatSurface()
  const register = useToolPermissionStore((state) => state.register)
  const prompts = useToolPermissionStore((state) => state.prompts)
  useEffect(() => register(chatId, toolCallId), [register, chatId, toolCallId])

  const prompt = prompts.find((p) => p.chatId === chatId && p.toolCallId === toolCallId)
  const outstandingIds = prompts
    .filter((p) => p.chatId === chatId && !p.requestId && !p.decision)
    .map((p) => p.toolCallId)
  const showBulkActions = chatId && outstandingIds.length > 1 && outstandingIds[0] === toolCallId
  // The server remembers one answer for every browser action, so say so.
  const isBrowserTool = isBrowserToolName(toolName)

  async function submit(decision: Decision, ids: string[]) {
    const { beginSubmission, finishSubmission } = useToolPermissionStore.getState()
    const requestId = beginSubmission(chatId, ids)
    if (!requestId) return
    try {
      const { results } = await requestJson(copilotToolPermissionContract, {
        body: { decisions: ids.map((id) => ({ toolCallId: id, decision })) },
        signal: AbortSignal.timeout(SUBMISSION_TIMEOUT_MS),
      })
      finishSubmission(requestId, results)
      if (results.some((result) => result.decision === 'always_allow')) {
        void queryClient.invalidateQueries({ queryKey: generalSettingsKeys.settings() })
      }
    } catch (error) {
      if (isGoneError(error)) {
        finishSubmission(requestId, [])
        return
      }
      finishSubmission(requestId)
      logger.error('Failed to submit tool permission decision', { toolCallId, decision, error })
      toast.error('Failed to save your choice. Try again.')
    }
  }

  const preview = argsPreview(params)
  const busy = !prompt || Boolean(prompt.requestId)

  if (prompt?.decision) {
    const outcome =
      prompt.decision === 'expired'
        ? 'This request is no longer active'
        : prompt.decision === 'skip'
          ? 'Skipped'
          : 'Allowed'
    return (
      <div className={ACTIVITY_ROW_CLASS}>
        <span
          aria-hidden='true'
          className={cn(ACTIVITY_ICON_SLOT_CLASS, 'text-[var(--text-icon)]')}
        >
          <ShieldCheck className='size-full' />
        </span>
        <span role='status' className='truncate text-sm text-[var(--text-tertiary)]'>
          {outcome}: {displayTitle.replace(/^Waiting for approval: /, '')}
        </span>
      </div>
    )
  }

  return (
    <div className='flex flex-col gap-1'>
      <div className={ACTIVITY_ROW_CLASS}>
        <span
          aria-hidden='true'
          className={cn(ACTIVITY_ICON_SLOT_CLASS, 'text-[var(--text-icon)]')}
        >
          <ShieldCheck className='size-full' />
        </span>
        <div className='flex min-w-0 flex-1 flex-wrap items-center gap-1'>
          {preview ? (
            <Tooltip.Root>
              <Tooltip.Trigger asChild>
                <span className='mr-1 min-w-0 flex-1 cursor-default truncate text-sm text-[var(--text-body)]'>
                  {displayTitle}
                </span>
              </Tooltip.Trigger>
              <Tooltip.Content>
                <div className='max-w-[320px]'>
                  <div className='mb-1 text-xs'>{toolName}</div>
                  <pre className='font-mono text-xs break-all whitespace-pre-wrap'>{preview}</pre>
                </div>
              </Tooltip.Content>
            </Tooltip.Root>
          ) : (
            <span className='mr-1 min-w-0 flex-1 truncate text-sm text-[var(--text-body)]'>
              {displayTitle}
            </span>
          )}

          <Chip
            variant='primary'
            disabled={busy}
            onClick={() => void submit('allow', [toolCallId])}
          >
            Allow
          </Chip>
          {isCapabilityAllowed('copilot.tool_auto_approval') && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Chip variant='border' rightIcon={ChevronDown} disabled={busy}>
                  Don't ask again
                </Chip>
              </DropdownMenuTrigger>
              <DropdownMenuContent align='start'>
                <DropdownMenuItem onSelect={() => void submit('allow_chat', [toolCallId])}>
                  {isBrowserTool ? 'Browser actions in this chat' : 'For this chat'}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void submit('always_allow', [toolCallId])}>
                  {isBrowserTool ? 'Browser actions in every chat' : 'For every chat'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
          <Chip disabled={busy} onClick={() => void submit('skip', [toolCallId])}>
            Skip
          </Chip>
        </div>
      </div>

      {showBulkActions && (
        <ActivityTextColumn>
          <div className='flex flex-wrap items-center gap-1'>
            <span className='mr-1 text-xs text-[var(--text-tertiary)]'>
              {outstandingIds.length} tools need permission
            </span>
            <Chip disabled={busy} onClick={() => void submit('allow', outstandingIds)}>
              Allow all
            </Chip>
            <Chip disabled={busy} onClick={() => void submit('skip', outstandingIds)}>
              Skip all
            </Chip>
          </div>
        </ActivityTextColumn>
      )}
    </div>
  )
}
