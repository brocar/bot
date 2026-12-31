'use client'

import { useState } from 'react'
import {
  Checkbox,
  Chip,
  ChipConfirmModal,
  ChipModalError,
  cn,
  OverflowText,
  scrollFadeAttributes,
  scrollFadeClass,
  toast,
  useScrollEdges,
} from '@sim/emcn'
import { Link as LinkIcon, ListChecks, Pencil, Plus, Trash, Unlink } from '@sim/emcn/icons'
import { formatRelativeTime } from '@sim/utils/formatting'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import type { IssuePatch } from '@/lib/api/contracts/issues'
import { ResourceLoadError } from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import { Resource } from '@/app/workspace/[workspaceId]/components/resource/resource'
import {
  IssueActivity,
  IssueLinker,
  IssueMarkdown,
} from '@/app/workspace/[workspaceId]/issues/[number]/components'
import {
  IssueEditor,
  IssueProperties,
  STATUS_LABELS,
} from '@/app/workspace/[workspaceId]/issues/components'
import IssuesLoading from '@/app/workspace/[workspaceId]/issues/loading'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { useDeleteIssue, useIssue, useUpdateIssue } from '@/hooks/queries/issues'
import { useWorkspaceMembersQuery } from '@/hooks/queries/workspace'

interface IssueViewProps {
  workspaceId: string
  number: number
}

type IssueDialog = 'edit' | 'delete' | 'new' | 'parent' | 'child'

/** A numbered issue and its immediate family. Each child links to its own branch. */
export function IssueView({ workspaceId, number }: IssueViewProps) {
  const router = useRouter()
  const [dialog, setDialog] = useState<IssueDialog | null>(null)
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const edges = useScrollEdges(scroller)
  const canEdit = useUserPermissionsContext().canEdit === true
  const query = useIssue(workspaceId, number)
  const members = useWorkspaceMembersQuery(workspaceId)
  const update = useUpdateIssue(workspaceId)
  const remove = useDeleteIssue(workspaceId)
  const base = `/workspace/${workspaceId}/issues`
  const breadcrumbs = [
    { label: 'Issues', icon: ListChecks, onClick: () => router.push(base) },
    { label: `#${number}`, terminal: true },
  ]

  function patch(number: number, data: IssuePatch) {
    update.mutate({ number, data }, { onError: (error) => toast.error(error.message) })
  }

  function close() {
    setDialog(null)
  }

  if (query.isPending || remove.isSuccess) return <IssuesLoading />
  if (query.isError && !remove.isPending) {
    return (
      <Resource>
        <Resource.Header breadcrumbs={breadcrumbs} />
        <ResourceLoadError message={query.error.message} onRetry={() => void query.refetch()} />
      </Resource>
    )
  }
  if (!query.data) return <IssuesLoading />
  const { issue, labels, children } = query.data
  const names = new Map(members.data?.map(({ userId, name }) => [userId, name]))
  const busy = update.isPending || remove.isPending

  return (
    <Resource>
      <Resource.Header
        breadcrumbs={breadcrumbs}
        actions={
          canEdit
            ? [
                {
                  id: 'delete',
                  text: 'Delete',
                  icon: Trash,
                  disabled: busy,
                  onSelect: () => {
                    remove.reset()
                    setDialog('delete')
                  },
                },
                { text: 'Edit', icon: Pencil, disabled: busy, onSelect: () => setDialog('edit') },
              ]
            : undefined
        }
      />
      <div
        ref={setScroller}
        {...scrollFadeAttributes(edges)}
        className={cn(
          '@container min-h-0 flex-1 overflow-y-auto text-[var(--text-body)]',
          scrollFadeClass
        )}
      >
        <div className='mx-auto grid max-w-6xl grid-cols-1 items-start gap-6 px-4 py-6 @min-[760px]:grid-cols-[minmax(0,1fr)_240px] @min-[760px]:gap-x-10 @min-[760px]:px-8'>
          <article className='min-w-0'>
            <h1 className='text-2xl wrap-anywhere'>
              {issue.title} <span className='text-[var(--text-muted)]'>#{issue.number}</span>
            </h1>
            <div className='mt-2 mb-6 flex flex-wrap items-center gap-x-3 gap-y-1 text-small text-[var(--text-muted)]'>
              <span
                className={
                  issue.status === 'open' ? 'text-[var(--text-body)]' : 'text-[var(--brand-blue)]'
                }
              >
                {STATUS_LABELS[issue.status]}
              </span>
              <span className='wrap-anywhere'>
                {issue.creatorId ? (names.get(issue.creatorId) ?? 'Unknown member') : 'System'}{' '}
                opened this issue{' '}
                <time dateTime={issue.createdAt}>{formatRelativeTime(issue.createdAt)}</time>
              </span>
            </div>
            {issue.description ? (
              <IssueMarkdown>{issue.description}</IssueMarkdown>
            ) : (
              <p className='text-sm text-[var(--text-muted)]'>No description</p>
            )}
          </article>
          <aside
            aria-label='Issue properties'
            className='grid min-w-0 grid-cols-1 gap-4 @min-[480px]:grid-cols-2 @min-[760px]:col-start-2 @min-[760px]:row-span-3 @min-[760px]:row-start-1 @min-[760px]:grid-cols-1'
          >
            <IssueProperties
              workspaceId={workspaceId}
              labels={labels}
              value={issue}
              disabled={busy}
              readOnly={!canEdit}
              onChange={(data) => patch(number, data)}
            />
            <div className='col-span-full flex flex-wrap items-center gap-1'>
              {issue.parentNumber ? (
                <>
                  <Link
                    prefetch={false}
                    href={`${base}/${issue.parentNumber}`}
                    className='text-small text-[var(--brand-blue)] hover:underline'
                  >
                    Parent issue #{issue.parentNumber}
                  </Link>
                  {canEdit && (
                    <Chip
                      aria-label='Detach from parent'
                      leftIcon={Unlink}
                      disabled={busy}
                      onClick={() => patch(number, { parentNumber: null })}
                    />
                  )}
                </>
              ) : (
                canEdit && (
                  <Chip leftIcon={LinkIcon} disabled={busy} onClick={() => setDialog('parent')}>
                    Set parent issue
                  </Chip>
                )
              )}
            </div>
          </aside>
          {(canEdit || children.length > 0) && (
            <section className='min-w-0 border-t border-[var(--border)] pt-5'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <h2 className='text-base'>
                  Sub-issues{' '}
                  {issue.childCount > 0 && (
                    <span className='text-small text-[var(--text-muted)]'>
                      {issue.completedChildCount}/{issue.childCount} done
                    </span>
                  )}
                </h2>
                {canEdit && (
                  <div className='flex flex-wrap gap-1'>
                    <Chip leftIcon={LinkIcon} disabled={busy} onClick={() => setDialog('child')}>
                      Add existing
                    </Chip>
                    <Chip
                      leftIcon={Plus}
                      variant='border'
                      disabled={busy}
                      onClick={() => setDialog('new')}
                    >
                      New sub-issue
                    </Chip>
                  </div>
                )}
              </div>
              {children.length > 0 && (
                <ul className='mt-2 divide-y divide-[var(--border)]'>
                  {children.map((child) => (
                    <li key={child.id} className='flex items-center gap-3 py-2 text-small'>
                      {canEdit && (
                        <Checkbox
                          aria-label={`Complete #${child.number}`}
                          checked={child.status === 'done'}
                          disabled={busy}
                          onCheckedChange={(checked) =>
                            patch(child.number, { status: checked ? 'done' : 'open' })
                          }
                        />
                      )}
                      <Link
                        href={`${base}/${child.number}`}
                        prefetch={false}
                        className='flex min-w-0 flex-1 items-center gap-2 hover:underline'
                      >
                        <span className='text-[var(--text-muted)]'>#{child.number}</span>
                        <OverflowText label={child.title} />
                        {child.childCount > 0 && (
                          <span className='text-caption text-[var(--text-muted)]'>
                            {child.completedChildCount}/{child.childCount}
                          </span>
                        )}
                      </Link>
                      <span className='text-caption text-[var(--text-muted)]'>
                        {STATUS_LABELS[child.status]}
                      </span>
                      {canEdit && (
                        <Chip
                          aria-label={`Detach #${child.number}`}
                          leftIcon={Unlink}
                          disabled={busy}
                          onClick={() => patch(child.number, { parentNumber: null })}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </section>
          )}
          <IssueActivity
            workspaceId={workspaceId}
            detail={query.data}
            names={names}
            canEdit={canEdit}
          />
        </div>
      </div>
      {canEdit && (dialog === 'edit' || dialog === 'new') && (
        <IssueEditor
          workspaceId={workspaceId}
          labels={labels}
          issue={dialog === 'edit' ? issue : undefined}
          parentNumber={dialog === 'new' ? number : undefined}
          onClose={close}
        />
      )}
      {canEdit && (dialog === 'parent' || dialog === 'child') && (
        <IssueLinker workspaceId={workspaceId} issue={issue} relation={dialog} onClose={close} />
      )}
      {canEdit && dialog === 'delete' && (
        <ChipConfirmModal
          open
          onOpenChange={close}
          title={`Delete issue #${number}?`}
          text='This removes the issue and its comments. Sub-issues are kept.'
          confirm={{
            label: 'Delete',
            pending: remove.isPending,
            onClick: () => remove.mutate(number, { onSuccess: () => router.replace(base) }),
          }}
        >
          <ChipModalError>{remove.error?.message}</ChipModalError>
        </ChipConfirmModal>
      )}
    </Resource>
  )
}
