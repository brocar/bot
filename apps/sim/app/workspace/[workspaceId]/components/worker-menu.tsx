'use client'

import { type ReactNode, useState } from 'react'
import type { ComboboxOption } from '@sim/emcn'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { WorkerPicker } from '@/app/workspace/[workspaceId]/components/worker-picker'
import { useWorkers } from '@/hooks/queries/workers'

interface WorkerMenuProps {
  workspaceId: string
  workerId?: string | null
  onWorkerIdChange: (workerId: string | null) => void
  allowOffline?: boolean
  disabled?: boolean
  renderTrigger?: (label: string) => ReactNode
  renderDirectory?: (inventory: {
    directories?: string[]
    isPending: boolean
    isError: boolean
    onRetry: () => void
  }) => ReactNode
}

/** Keeps unavailable selections explicit; inventory changes never choose a different target. */
export function WorkerMenu({
  workspaceId,
  workerId,
  onWorkerIdChange,
  allowOffline = false,
  disabled,
  renderTrigger,
  renderDirectory,
}: WorkerMenuProps) {
  const { workersEnabled } = useDeploymentShape()
  const [cursors, setCursors] = useState([''])
  const [selectedCursor, setSelectedCursor] = useState('')
  const cursor = cursors[cursors.length - 1] ?? ''
  const inventory = useWorkers(workspaceId, cursor)
  const selectedPage = useWorkers(
    workspaceId,
    selectedCursor,
    Boolean(workerId) && selectedCursor !== cursor
  )
  const workers = workersEnabled ? (inventory.data?.workers ?? []) : []
  const currentWorker = workers.find((worker) => worker.workerId === workerId)
  const selectedInventory = currentWorker ? inventory : selectedPage
  const selectedWorker = workersEnabled
    ? selectedInventory.data?.workers.find((worker) => worker.workerId === workerId)
    : undefined

  if (currentWorker && selectedCursor !== cursor) setSelectedCursor(cursor)
  const targetLabel = !workerId
    ? 'Sim'
    : !workersEnabled
      ? `Sim Worker: ${workerId} (workers disabled)`
      : selectedInventory.isError
        ? `Sim Worker: ${workerId} (status unavailable)`
        : selectedWorker
          ? `Sim Worker: ${selectedWorker.name}${selectedWorker.status === 'online' ? '' : ' (offline)'}`
          : `Sim Worker: ${workerId}${inventory.isPending ? '' : ' (not listed)'}`

  const options: ComboboxOption[] = [{ value: '', label: 'Sim' }]
  if (workerId && !currentWorker)
    options.push({ value: workerId, label: targetLabel, disabled: true })
  for (const worker of workers) {
    options.push({
      value: worker.workerId,
      label:
        worker.workerId === workerId
          ? targetLabel
          : `Sim Worker: ${worker.name}${worker.status === 'online' ? '' : ' (offline)'}`,
      disabled: (!allowOffline && worker.status !== 'online') || inventory.isError,
    })
  }
  const actions: ComboboxOption[] = []
  if (workersEnabled) {
    if (inventory.isPending)
      actions.push({ value: 'loading', label: 'Loading workers…', disabled: true })
    else if (inventory.isError) {
      actions.push(
        { value: 'error', label: 'Could not load workers', disabled: true },
        { value: 'retry', label: 'Retry', onSelect: () => void inventory.refetch() }
      )
    } else if (!workers.length)
      actions.push({ value: 'empty', label: 'No Sim Workers', disabled: true })
    if (cursors.length > 1)
      actions.push({
        value: 'previous',
        label: 'Previous workers',
        keepOpen: true,
        onSelect: () => setCursors((pages) => pages.slice(0, -1)),
      })
    const nextCursor = inventory.data?.nextCursor
    if (inventory.data?.hasMore && nextCursor)
      actions.push({
        value: 'more',
        label: 'More workers',
        keepOpen: true,
        onSelect: () => setCursors((pages) => [...pages, nextCursor]),
      })
  }
  return (
    <>
      <WorkerPicker
        title={renderTrigger ? 'Execution target' : 'Code execution target'}
        value={workerId}
        options={options}
        actions={actions}
        onChange={onWorkerIdChange}
        disabled={disabled}
        renderTrigger={renderTrigger}
      />
      {workerId &&
        renderDirectory?.({
          directories: selectedWorker?.directories,
          isPending: Boolean(workersEnabled) && selectedInventory.isPending,
          isError: selectedInventory.isError,
          onRetry: () => void selectedInventory.refetch(),
        })}
    </>
  )
}
