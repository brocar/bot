'use client'

import type { ReactNode } from 'react'
import type { ComboboxOption } from '@sim/emcn'
import { WorkerPicker } from '@/app/workspace/[workspaceId]/components/worker-picker'

interface WorkerDirectoryMenuProps {
  directories?: string[]
  isPending: boolean
  isError: boolean
  onRetry: () => void
  value?: string | null
  onChange: (directory: string | null) => void
  disabled?: boolean
  renderTrigger?: (label: string) => ReactNode
}

/** An omitted pick requests a temporary directory; missing picks remain explicit. */
export function WorkerDirectoryMenu({
  directories,
  isPending,
  isError,
  onRetry,
  value,
  onChange,
  disabled,
  renderTrigger,
}: WorkerDirectoryMenuProps) {
  const options: ComboboxOption[] = [{ value: '', label: 'Temporary directory' }]
  if (value && !directories?.includes(value)) {
    const label = isError
      ? `${value} (status unavailable)`
      : isPending
        ? value
        : `${value} (not listed)`
    options.push({ value, label, disabled: true })
  }
  for (const directory of directories ?? []) {
    options.push({
      value: directory,
      label: isError && directory === value ? `${directory} (status unavailable)` : directory,
      disabled: isError,
    })
  }
  const actions: ComboboxOption[] = []
  if (isPending) actions.push({ value: 'loading', label: 'Loading directories…', disabled: true })
  else if (isError) {
    actions.push(
      { value: 'error', label: 'Could not load directories', disabled: true },
      { value: 'retry', label: 'Retry', onSelect: onRetry }
    )
  } else if (!directories?.length) {
    actions.push({
      value: 'empty',
      label: directories ? 'No working directories' : 'Worker not listed',
      disabled: true,
    })
  }
  return (
    <WorkerPicker
      title='Working directory'
      value={value}
      onChange={onChange}
      options={options}
      actions={actions}
      disabled={disabled}
      renderTrigger={renderTrigger}
    />
  )
}
