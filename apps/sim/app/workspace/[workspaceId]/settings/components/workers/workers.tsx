'use client'

import { useState } from 'react'
import { Chip, ChipConfirmModal, ChipTag } from '@sim/emcn'
import { DesktopTower } from '@sim/emcn/icons'
import { getErrorMessage } from '@sim/utils/errors'
import { useQueryState } from 'nuqs'
import { canMutateWorkspaceSettingsSection } from '@/components/settings/navigation'
import { SettingsPanel } from '@/components/settings/settings-panel'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'
import { useWorkspaceHostContext } from '@/app/workspace/[workspaceId]/providers/workspace-host-provider'
import { useUserPermissionsContext } from '@/app/workspace/[workspaceId]/providers/workspace-permissions-provider'
import { RowActionsMenu } from '@/app/workspace/[workspaceId]/settings/components/row-actions-menu'
import {
  SettingsEmptyState,
  SettingsQueryErrorState,
} from '@/app/workspace/[workspaceId]/settings/components/settings-empty-state'
import {
  RESOURCE_LIST_STACK,
  SettingsResourceRow,
} from '@/app/workspace/[workspaceId]/settings/components/settings-resource-row'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { WorkerEnrollmentModal } from '@/app/workspace/[workspaceId]/settings/components/workers/enrollment-modal'
import { workerCursorParam } from '@/app/workspace/[workspaceId]/settings/components/workers/search-params'
import { useRevokeWorkerDevice, useWorkers } from '@/hooks/queries/workers'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

const STATUS_LABELS = {
  never_seen: 'Never seen',
  online: 'Online',
  stale: 'Stale',
  revoked: 'Revoked',
  expired: 'Expired',
} as const

/** Opt-in workspace inventory; read access never grants enrollment or revocation controls. */
export function Workers() {
  const { workersEnabled } = useDeploymentShape()
  const { workspace } = useWorkspaceHostContext()
  const userPermissions = useUserPermissionsContext()
  if (!workersEnabled || !userPermissions.canRead) {
    return (
      <SettingsPanel>
        <SettingsEmptyState>Workers are unavailable.</SettingsEmptyState>
      </SettingsPanel>
    )
  }
  const canManage = canMutateWorkspaceSettingsSection('workers', userPermissions)
  return (
    <WorkerInventory
      key={`${workspace.id}:${canManage}`}
      workspaceId={workspace.id}
      canManage={canManage}
    />
  )
}

interface WorkerInventoryProps {
  workspaceId: string
  canManage: boolean
}

function WorkerInventory({ workspaceId, canManage }: WorkerInventoryProps) {
  const requestLeave = useSettingsDirtyStore((state) => state.requestLeave)
  const [cursor, setCursor] = useQueryState(workerCursorParam.key, workerCursorParam.parser)
  const inventory = useWorkers(workspaceId, cursor)
  const revoke = useRevokeWorkerDevice()
  const [enrolling, setEnrolling] = useState(false)
  const [revokeTarget, setRevokeTarget] = useState<{ workerId: string; name: string } | null>(null)

  const data = inventory.data
  return (
    <>
      <SettingsPanel
        actions={
          canManage
            ? [{ text: 'Enroll worker', variant: 'primary', onSelect: () => setEnrolling(true) }]
            : []
        }
      >
        <SettingsSection label='Devices'>
          {inventory.isError && (
            <SettingsQueryErrorState
              error={inventory.error}
              fallback={
                data
                  ? 'Could not refresh workers. Showing the last loaded list.'
                  : 'Could not load workers.'
              }
              isRetrying={inventory.isFetching}
              onRetry={() => {
                void inventory.refetch()
              }}
              variant='inline'
            />
          )}
          {!data && !inventory.isError && (
            <SettingsEmptyState variant='inline'>Loading workers…</SettingsEmptyState>
          )}
          {data &&
            (data.workers.length === 0 ? (
              <SettingsEmptyState variant='inline'>
                {cursor ? 'No workers on this page.' : 'No workers enrolled.'}
              </SettingsEmptyState>
            ) : (
              <div className={RESOURCE_LIST_STACK}>
                {data.workers.map((worker) => (
                  <SettingsResourceRow
                    key={worker.workerId}
                    icon={<DesktopTower />}
                    title={worker.name}
                    description={`${worker.platform === 'linux' ? 'Linux' : 'Windows'} · Last seen: ${worker.lastSeenAt ? new Date(worker.lastSeenAt).toLocaleString() : 'Never'} · ${worker.workerId}`}
                    badge={<ChipTag>{STATUS_LABELS[worker.status]}</ChipTag>}
                    trailing={
                      canManage && worker.status !== 'revoked' ? (
                        <RowActionsMenu
                          label={`Actions for ${worker.name}`}
                          actions={[
                            {
                              label: 'Revoke device',
                              destructive: true,
                              onSelect: () => {
                                revoke.reset()
                                setRevokeTarget({ workerId: worker.workerId, name: worker.name })
                              },
                            },
                          ]}
                        />
                      ) : undefined
                    }
                  />
                ))}
              </div>
            ))}
          {(cursor || data?.hasMore) && (
            <div className='mt-3 flex justify-end gap-2'>
              <Chip
                disabled={!cursor || inventory.isFetching}
                onClick={() => {
                  requestLeave(() => {
                    void setCursor(null)
                  })
                }}
              >
                First page
              </Chip>
              <Chip
                disabled={!data?.hasMore || !data.nextCursor || inventory.isFetching}
                onClick={() => {
                  requestLeave(() => {
                    if (data?.nextCursor) void setCursor(data.nextCursor)
                  })
                }}
              >
                Next page
              </Chip>
            </div>
          )}
        </SettingsSection>
      </SettingsPanel>
      {canManage && enrolling && (
        <WorkerEnrollmentModal workspaceId={workspaceId} onClose={() => setEnrolling(false)} />
      )}
      {canManage && revokeTarget && (
        <ChipConfirmModal
          open
          title='Revoke worker device'
          text={`Revoke access for “${revokeTarget.name}”? This worker will no longer be able to connect. Signing out locally does not restore access.`}
          onOpenChange={(open) => {
            if (!open) setRevokeTarget(null)
          }}
          confirm={{
            label: 'Revoke device',
            pendingLabel: 'Revoking…',
            pending: revoke.isPending,
            onClick: () =>
              revoke.mutate(
                { workspaceId, workerId: revokeTarget.workerId },
                { onSuccess: () => setRevokeTarget(null) }
              ),
          }}
        >
          {revoke.error && (
            <p role='alert' className='px-2 text-caption text-[var(--text-error)]'>
              {getErrorMessage(revoke.error, 'Could not revoke device.')}
            </p>
          )}
        </ChipConfirmModal>
      )}
    </>
  )
}
