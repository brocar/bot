'use client'

import type { ReactNode } from 'react'
import { Chip, DropdownMenuTrigger, OverflowText, Tooltip } from '@sim/emcn'
import { DesktopTower, Folder } from '@sim/emcn/icons'
import { WorkerDirectoryMenu } from '@/app/workspace/[workspaceId]/components/worker-directory-menu'
import { WorkerMenu } from '@/app/workspace/[workspaceId]/components/worker-menu'
import { useMothershipExecutionTargetStore } from '@/stores/mothership-execution-target/store'

interface ExecutionTargetSelectorProps {
  workspaceId: string
  scope: string
}

interface ExecutionTargetChipProps {
  title: string
  label: string
  icon: ReactNode
}

function ExecutionTargetChip({ title, label, icon }: ExecutionTargetChipProps) {
  return (
    <Tooltip.Root preferAbove>
      <Tooltip.Trigger asChild>
        <DropdownMenuTrigger asChild>
          <Chip
            shape='round'
            aria-label={title}
            aria-description={label}
            leftAdornment={
              <>
                {icon}
                <span className='max-w-[200px] min-w-0 @max-[440px]/input-toolbar:hidden'>
                  <OverflowText
                    label={label}
                    className='text-sm text-[var(--text-icon)]'
                    focusTarget='nearest-interactive'
                  />
                </span>
              </>
            }
          />
        </DropdownMenuTrigger>
      </Tooltip.Trigger>
      <Tooltip.Content>
        {title}: {label}
      </Tooltip.Content>
    </Tooltip.Root>
  )
}

/** Keeps unavailable selections explicit; inventory changes never choose a different target. */
export function ExecutionTargetSelector({ workspaceId, scope }: ExecutionTargetSelectorProps) {
  const workerId = useMothershipExecutionTargetStore((state) => state.workerIds[scope])
  const setWorkerId = useMothershipExecutionTargetStore((state) => state.setWorkerId)
  const directory = useMothershipExecutionTargetStore((state) => state.workerDirectories[scope])
  const setWorkerDirectory = useMothershipExecutionTargetStore((state) => state.setWorkerDirectory)

  return (
    <WorkerMenu
      key={workspaceId}
      workspaceId={workspaceId}
      workerId={workerId}
      onWorkerIdChange={(id) => setWorkerId(scope, id)}
      renderTrigger={(targetLabel) => (
        <ExecutionTargetChip
          title='Execution target'
          label={targetLabel}
          icon={
            <DesktopTower className='hidden size-[14px] text-[var(--text-icon)] @max-[440px]/input-toolbar:block' />
          }
        />
      )}
      renderDirectory={(inventory) => (
        <WorkerDirectoryMenu
          {...inventory}
          value={directory}
          onChange={(value) => setWorkerDirectory(scope, value)}
          renderTrigger={(label) => (
            <ExecutionTargetChip
              title='Working directory'
              label={label}
              icon={
                <Folder className='hidden size-[14px] text-[var(--text-icon)] @max-[440px]/input-toolbar:block' />
              }
            />
          )}
        />
      )}
    />
  )
}
