'use client'

import type { ReactNode } from 'react'
import { Label } from '@sim/emcn'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { WorkerDirectoryMenu } from '@/app/workspace/[workspaceId]/components/worker-directory-menu'
import { WorkerMenu } from '@/app/workspace/[workspaceId]/components/worker-menu'
import { useWorkflowScope } from '@/app/workspace/[workspaceId]/providers/workflow-scope-provider'
import { useSubBlockValue } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/hooks/use-sub-block-value'

interface WorkerSelectorProps {
  blockId: string
  subBlockId: string
  disabled?: boolean
  isPreview?: boolean
  previewValue?: unknown
  directoryPreviewValue?: unknown
}

interface WorkerFieldVisibilityProps extends WorkerSelectorProps {
  children: ReactNode
}

/** Keeps a disabled deployment's existing selection visible so it can be cleared explicitly. */
export function WorkerFieldVisibility({
  blockId,
  subBlockId,
  isPreview,
  previewValue,
  children,
}: WorkerFieldVisibilityProps) {
  const { workersEnabled } = useDeploymentShape()
  const [storeValue] = useSubBlockValue<string>(blockId, subBlockId)
  const value = isPreview ? previewValue : storeValue
  return workersEnabled || value ? children : null
}

/** Stores only an explicit static target; presence changes never replace the selection. */
export function WorkerSelector({
  blockId,
  subBlockId,
  disabled = false,
  isPreview = false,
  previewValue,
  directoryPreviewValue,
}: WorkerSelectorProps) {
  const { workspaceId } = useWorkflowScope()
  const [storeValue, setStoreValue] = useSubBlockValue<string>(blockId, subBlockId)
  const value = isPreview ? previewValue : storeValue
  const workerId = typeof value === 'string' ? value : ''
  const [storedDirectory, setStoredDirectory] = useSubBlockValue<string>(blockId, 'workerDirectory')
  const directory = isPreview ? directoryPreviewValue : storedDirectory

  return (
    <WorkerMenu
      key={workspaceId}
      workspaceId={workspaceId ?? ''}
      workerId={workerId}
      onWorkerIdChange={(id) => {
        if ((id ?? '') !== workerId) setStoredDirectory('')
        setStoreValue(id ?? '')
      }}
      allowOffline
      disabled={disabled || isPreview || !workspaceId}
      renderDirectory={(inventory) => (
        <div className='mt-4 flex flex-col gap-[9px]'>
          <Label className='text-small text-[var(--text-muted)]'>Working directory</Label>
          <WorkerDirectoryMenu
            {...inventory}
            value={typeof directory === 'string' ? directory : null}
            onChange={(value) => setStoredDirectory(value ?? '')}
            disabled={disabled || isPreview || !workspaceId}
          />
        </div>
      )}
    />
  )
}
