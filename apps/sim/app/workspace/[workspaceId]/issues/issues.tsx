'use client'

import { useMemo, useState } from 'react'
import { Chip, ChipSelect, Loader } from '@sim/emcn'
import {
  Calendar,
  ChartColumn,
  Circle,
  CircleCheck,
  Clock,
  ListChecks,
  Plus,
  TagIcon,
} from '@sim/emcn/icons'
import { useRouter } from 'next/navigation'
import { useQueryStates } from 'nuqs'
import { EmptyState } from '@/components/empty-state/empty-state'
import { issueStatusSchema } from '@/lib/api/contracts/issues'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { ResourceActionBar } from '@/app/workspace/[workspaceId]/components/resource/components/action-bar'
import { ownerCell } from '@/app/workspace/[workspaceId]/components/resource/components/owner-cell'
import {
  ResourceLoadError,
  ResourceNoResults,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-empty-state'
import {
  ResourceFilterPanel,
  ResourceFilterSection,
} from '@/app/workspace/[workspaceId]/components/resource/components/resource-options'
import { timeCell } from '@/app/workspace/[workspaceId]/components/resource/components/time-cell'
import {
  Resource,
  type ResourceColumn,
  type ResourceRow,
} from '@/app/workspace/[workspaceId]/components/resource/resource'
import { useResourceRowSelection } from '@/app/workspace/[workspaceId]/components/resource/use-resource-row-selection'
import {
  AssigneeSelect,
  IssueEditor,
  IssuePager,
  LabelManager,
  PRIORITY_LABELS,
  STATUS_LABELS,
  STATUS_OPTIONS,
} from '@/app/workspace/[workspaceId]/issues/components'
import { issueParsers, issueSortParams } from '@/app/workspace/[workspaceId]/issues/search-params'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { useIssues } from '@/hooks/queries/issues'
import { useWorkspaceMembersQuery } from '@/hooks/queries/workspace'
import { useDebouncedSearchSetter } from '@/hooks/use-debounced-search-setter'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'
import { useUrlSort } from '@/hooks/use-url-sort'

const COLUMNS: ResourceColumn[] = [
  { id: 'title', header: 'Name' },
  { id: 'status', header: 'Status' },
  { id: 'priority', header: 'Priority' },
  { id: 'assignee', header: 'Assignee' },
  { id: 'labels', header: 'Labels' },
  { id: 'dueDate', header: 'Due date' },
  { id: 'updatedAt', header: 'Last updated' },
]

interface IssuesProps {
  workspaceId: string
}

/** Workspace issue list with shareable server-side search, filters and pagination. */
export function Issues({ workspaceId }: IssuesProps) {
  const router = useRouter()
  const { canEdit } = useUserPermissionsContext()
  const [dialog, setDialog] = useState<'new' | 'labels' | null>(null)
  const [filters, setFilters] = useQueryStates(issueParsers, {
    history: 'replace',
    clearOnDefault: true,
  })
  const { status, assigneeId, labelId } = filters
  const page = Math.max(1, filters.page)
  const setSearch = useDebouncedSearchSetter((value, options) =>
    setFilters({ search: value, page: 1 }, options)
  )
  const search = useSearchFilterValue(filters.search, SEARCH_DEBOUNCE_MS).trim()
  const { sort, dir, activeSort, onSort, onClear } = useUrlSort(issueSortParams)
  const query = useIssues(workspaceId, {
    sort,
    dir,
    search: search || undefined,
    status: status ?? undefined,
    assigneeId: assigneeId || undefined,
    labelId: labelId || undefined,
    page,
  })
  const members = useWorkspaceMembersQuery(workspaceId)
  const membersById = new Map(members.data?.map((member) => [member.userId, member]))
  const labels = query.data?.labels ?? []
  const labelNames = new Map(labels.map((label) => [label.id, label.name]))
  const tags = []
  if (status)
    tags.push({
      label: `Status: ${STATUS_LABELS[status]}`,
      onRemove: () => setFilters({ status: null, page: 1 }),
    })
  if (assigneeId)
    tags.push({
      label: `Assignee: ${membersById.get(assigneeId)?.name ?? 'Unknown member'}`,
      onRemove: () => setFilters({ assigneeId: null, page: 1 }),
    })
  if (labelId)
    tags.push({
      label: `Label: ${labelNames.get(labelId) ?? 'Unknown label'}`,
      onRemove: () => setFilters({ labelId: null, page: 1 }),
    })
  const filtered = Boolean(search || tags.length)
  const clear = () => setFilters(null)
  const base = `/workspace/${workspaceId}/issues`
  const issues = query.data?.issues
  const visibleRowIds = useMemo(() => issues?.map((issue) => String(issue.number)) ?? [], [issues])
  const { selectable, selectedRowIds } = useResourceRowSelection({
    visibleRowIds,
    isKeyboardBlocked: () => !canEdit || dialog !== null,
  })
  const rows: ResourceRow[] = (issues ?? []).map((issue) => {
    const StatusIcon =
      issue.status === 'done' ? CircleCheck : issue.status === 'in_progress' ? Clock : Circle
    const parent = issue.parentNumber ? `#${issue.parentNumber} / ` : ''
    const progress = issue.childCount ? ` (${issue.completedChildCount}/${issue.childCount})` : ''
    return {
      id: String(issue.number),
      cells: {
        title: {
          icon: <ListChecks className='size-[14px]' />,
          label: `${parent}#${issue.number} ${issue.title}${progress}`,
        },
        status: {
          icon: <StatusIcon className='size-[14px]' />,
          label: STATUS_LABELS[issue.status],
        },
        priority: {
          icon: issue.priority && <ChartColumn className='size-[14px]' />,
          label: issue.priority && PRIORITY_LABELS[issue.priority],
        },
        assignee: ownerCell(issue.assigneeId, membersById),
        labels: {
          icon: issue.labelIds.length > 0 && <TagIcon className='size-[14px]' />,
          label: issue.labelIds.map((id) => labelNames.get(id)).join(', '),
        },
        dueDate: {
          icon: issue.dueDate && <Calendar className='size-[14px]' />,
          label: issue.dueDate,
        },
        updatedAt: timeCell(issue.updatedAt),
      },
    }
  })

  return (
    <Resource>
      <Resource.Header
        icon={ListChecks}
        title='Issues'
        actions={
          canEdit
            ? [
                {
                  text: 'Labels',
                  icon: TagIcon,
                  disabled: !query.data,
                  onSelect: () => setDialog('labels'),
                },
                {
                  text: 'New issue',
                  icon: Plus,
                  variant: 'primary',
                  disabled: !query.data,
                  onSelect: () => setDialog('new'),
                },
              ]
            : undefined
        }
      />
      <Resource.Options
        search={{
          value: filters.search,
          onChange: setSearch,
          onClearAll: () => setSearch(''),
          placeholder: 'Search issues...',
          maxLength: 256,
        }}
        sort={{
          options: [
            { id: 'title', label: 'Name' },
            { id: 'number', label: 'Issue number' },
            { id: 'status', label: 'Status' },
            { id: 'dueDate', label: 'Due date' },
            { id: 'updatedAt', label: 'Last updated' },
          ],
          active: activeSort,
          onSort: (column, direction) => {
            onSort(column, direction)
            void setFilters({ page: 1 })
          },
          onClear: () => {
            onClear()
            void setFilters({ page: 1 })
          },
        }}
        filterTags={tags}
        filter={{
          content: (
            <ResourceFilterPanel>
              <ResourceFilterSection label='Status'>
                <ChipSelect
                  aria-label='Status'
                  fullWidth
                  options={[{ value: '', label: 'All statuses' }, ...STATUS_OPTIONS]}
                  value={status ?? ''}
                  placeholder='All statuses'
                  onChange={(value) =>
                    setFilters({ status: value ? issueStatusSchema.parse(value) : null, page: 1 })
                  }
                />
              </ResourceFilterSection>
              <ResourceFilterSection label='Assignee'>
                <AssigneeSelect
                  workspaceId={workspaceId}
                  filter
                  value={assigneeId}
                  onChange={(id) => setFilters({ assigneeId: id, page: 1 })}
                />
              </ResourceFilterSection>
              <ResourceFilterSection label='Label'>
                <ChipSelect
                  aria-label='Label'
                  fullWidth
                  searchable
                  options={[
                    { value: '', label: 'All labels' },
                    ...labels.map(({ id, name }) => ({ value: id, label: name })),
                  ]}
                  value={labelId}
                  placeholder='All labels'
                  onChange={(value) => setFilters({ labelId: value, page: 1 })}
                />
              </ResourceFilterSection>
            </ResourceFilterPanel>
          ),
        }}
      />
      {query.isError ? (
        <ResourceLoadError message={query.error.message} onRetry={() => void query.refetch()} />
      ) : query.isPending ? (
        <div className='flex flex-1 items-center justify-center'>
          <Loader />
        </div>
      ) : (
        <>
          <Resource.Table
            key={page}
            columns={COLUMNS}
            rows={rows}
            selectable={canEdit ? selectable : undefined}
            overlay={canEdit && <ResourceActionBar selectedCount={selectedRowIds.size} />}
            onRowClick={(number) => router.push(`${base}/${number}`)}
            emptyState={
              filtered ? (
                <ResourceNoResults search={search} filterCount={tags.length} onClear={clear} />
              ) : (
                <EmptyState
                  title={page > 1 ? 'No issues on this page' : 'No issues yet'}
                  action={
                    page === 1 &&
                    canEdit && (
                      <Chip variant='primary' leftIcon={Plus} onClick={() => setDialog('new')}>
                        New issue
                      </Chip>
                    )
                  }
                />
              )
            }
          />
          <IssuePager
            page={page}
            hasMore={query.data.hasMore}
            onChange={(page) => setFilters({ page })}
          />
        </>
      )}
      {canEdit && dialog === 'new' && (
        <IssueEditor
          workspaceId={workspaceId}
          labels={labels}
          onClose={() => setDialog(null)}
          onCreated={(issue) => router.push(`${base}/${issue.number}`)}
        />
      )}
      {canEdit && dialog === 'labels' && (
        <LabelManager workspaceId={workspaceId} labels={labels} onClose={() => setDialog(null)} />
      )}
    </Resource>
  )
}
