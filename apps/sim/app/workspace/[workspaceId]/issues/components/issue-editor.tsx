import { useState } from 'react'
import {
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
} from '@sim/emcn'
import { ListChecks } from '@sim/emcn/icons'
import type { Issue, IssueInput, IssueLabel } from '@/lib/api/contracts/issues'
import { IssueProperties } from '@/app/workspace/[workspaceId]/issues/components/issue-properties'
import { useCreateIssue, useUpdateIssue } from '@/hooks/queries/issues'

interface IssueEditorProps {
  workspaceId: string
  labels: IssueLabel[]
  issue?: Issue
  parentNumber?: number
  onClose: () => void
  onCreated?: (issue: Issue) => void
}

/** New issues accept initial properties. Existing issues save only the edited text fields. */
export function IssueEditor({
  workspaceId,
  labels,
  issue,
  parentNumber,
  onClose,
  onCreated,
}: IssueEditorProps) {
  const [original] = useState(() => ({
    title: issue?.title ?? '',
    description: issue?.description ?? '',
  }))
  const [draft, setDraft] = useState<IssueInput>(original)
  const changes = {
    ...(draft.title.trim() !== original.title && { title: draft.title.trim() }),
    ...(draft.description !== original.description && { description: draft.description }),
  }
  const create = useCreateIssue(workspaceId)
  const update = useUpdateIssue(workspaceId)
  const mutation = issue ? update : create
  const title = issue
    ? `Edit issue #${issue.number}`
    : parentNumber
      ? `New sub-issue of #${parentNumber}`
      : 'New issue'
  const availableLabels = new Set(labels.map((label) => label.id))
  const labelIds = draft.labelIds?.filter((id) => availableLabels.has(id))

  function save() {
    if (issue) {
      update.mutate({ number: issue.number, data: changes }, { onSuccess: onClose })
    } else {
      create.mutate(
        { ...draft, labelIds, parentNumber },
        {
          onSuccess: (created) => {
            onClose()
            onCreated?.(created)
          },
        }
      )
    }
  }

  return (
    <ChipModal
      open
      onOpenChange={onClose}
      srTitle={title}
      size='lg'
      dismissDisabled={mutation.isPending}
    >
      <ChipModalHeader icon={ListChecks} onClose={onClose}>
        {title}
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Title'
          required
          maxLength={500}
          value={draft.title}
          onChange={(title) => setDraft({ ...draft, title })}
          disabled={mutation.isPending}
        />
        <ChipModalField
          type='textarea'
          title='Description'
          placeholder='Write a description in Markdown...'
          rows={issue ? 10 : 4}
          resizable
          maxLength={50000}
          value={draft.description ?? ''}
          onChange={(description) => setDraft({ ...draft, description })}
          disabled={mutation.isPending}
        />
        {!issue && (
          <div className='grid grid-cols-1 gap-y-4 sm:grid-cols-2'>
            <IssueProperties
              workspaceId={workspaceId}
              labels={labels}
              inModal
              value={{ ...draft, labelIds }}
              disabled={mutation.isPending}
              onChange={(patch) => setDraft({ ...draft, ...patch })}
            />
          </div>
        )}
        <ChipModalError>{mutation.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        primaryAction={{
          label: issue ? 'Save' : parentNumber ? 'Create sub-issue' : 'Create issue',
          onClick: save,
          disabled:
            !draft.title.trim() ||
            mutation.isPending ||
            (issue !== undefined && !Object.keys(changes).length),
        }}
      />
    </ChipModal>
  )
}
