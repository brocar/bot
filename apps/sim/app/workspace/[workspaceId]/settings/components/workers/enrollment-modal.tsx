'use client'

import { useEffect, useRef, useState } from 'react'
import { Chip, ChipConfirmModal, ChipInput, ChipModalField } from '@sim/emcn'
import { getErrorMessage } from '@sim/utils/errors'
import type { ContractJsonResponse } from '@/lib/api/contracts/types'
import type { issueWorkerEnrollmentContract } from '@/lib/api/contracts/workers'
import { useIssueWorkerEnrollment, useRevokeWorkerEnrollment } from '@/hooks/queries/workers'

interface WorkerEnrollmentModalProps {
  workspaceId: string
  onClose: () => void
}

/** Owns the sole transient copy of an enrollment code; unmounting clears it. */
export function WorkerEnrollmentModal({ workspaceId, onClose }: WorkerEnrollmentModalProps) {
  const request = useRef<AbortController | null>(null)
  const [enrollment, setEnrollment] = useState<ContractJsonResponse<
    typeof issueWorkerEnrollmentContract
  > | null>(null)
  const [revealed, setRevealed] = useState(false)
  const [origin, setOrigin] = useState('')
  const issue = useIssueWorkerEnrollment({ onIssued: setEnrollment })
  const revoke = useRevokeWorkerEnrollment()
  const expiresAt = enrollment?.expiresAt

  useEffect(() => {
    const controller = new AbortController()
    request.current = controller
    setOrigin(window.location.origin)
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!expiresAt) return
    const timeout = setTimeout(onClose, Math.max(0, Date.parse(expiresAt) - Date.now()))
    return () => clearTimeout(timeout)
  }, [expiresAt, onClose])

  const generate = () => {
    const signal = request.current?.signal
    if (signal) issue.mutate({ workspaceId, signal })
  }
  const revokeCode = () => {
    if (!enrollment) return
    revoke.mutate({ workspaceId, enrollmentId: enrollment.enrollmentId }, { onSuccess: onClose })
  }

  return (
    <ChipConfirmModal
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
      title='Enroll a Linux worker'
      text={
        enrollment
          ? 'Use this code to connect one Linux machine. It expires in ten minutes. Closing this dialog hides the code but does not revoke it.'
          : 'Generate a one-time code and enter it at the Linux CLI’s hidden prompt. Never put it in a command, URL, or shell history.'
      }
      dismissLabel={enrollment ? 'Done' : 'Cancel'}
      confirm={{
        label: enrollment ? 'Revoke code' : 'Generate code',
        variant: enrollment ? 'destructive' : 'primary',
        onClick: enrollment ? revokeCode : generate,
        pending: issue.isPending || revoke.isPending,
        pendingLabel: enrollment ? 'Revoking…' : 'Generating…',
      }}
    >
      <ChipModalField
        type='custom'
        title='Join command'
        hint='Run from the repository root on Linux with Bun 1.5+ and flock. Use trusted HTTPS for another machine.'
      >
        <code className='text-caption break-all'>
          bun --no-env-file apps/worker/src/main.ts join {origin || '<platform-origin>'}
        </code>
      </ChipModalField>
      <ChipModalField type='custom' title='Start heartbeat after joining'>
        <code className='text-caption break-all'>
          bun --no-env-file apps/worker/src/main.ts connect
        </code>
      </ChipModalField>
      {enrollment && (
        <ChipModalField
          type='custom'
          title='Enrollment code'
          hint={`Expires ${new Date(enrollment.expiresAt).toLocaleString()}. Paste only at the hidden enrollment prompt.`}
        >
          {(aria) => (
            <ChipInput
              {...aria}
              aria-label='Enrollment code'
              readOnly
              autoComplete='off'
              type={revealed ? 'text' : 'password'}
              value={enrollment.code}
              endAdornment={
                <Chip
                  onClick={() => setRevealed((value) => !value)}
                  aria-label={revealed ? 'Hide enrollment code' : 'Show enrollment code'}
                >
                  {revealed ? 'Hide' : 'Show'}
                </Chip>
              }
            />
          )}
        </ChipModalField>
      )}
      {(issue.error || revoke.error) && (
        <p role='alert' className='px-2 text-caption text-[var(--text-error)]'>
          {getErrorMessage(issue.error || revoke.error, 'Enrollment request failed.')}
        </p>
      )}
    </ChipConfirmModal>
  )
}
