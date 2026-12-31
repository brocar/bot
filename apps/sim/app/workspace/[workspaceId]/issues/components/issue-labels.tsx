import { useState } from 'react'
import {
  Chip,
  ChipConfirmModal,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalFooter,
  ChipModalHeader,
  ChipTag,
  OverflowText,
} from '@sim/emcn'
import { Pencil, TagIcon, Trash } from '@sim/emcn/icons'
import type { IssueLabel } from '@/lib/api/contracts/issues'
import {
  useCreateIssueLabel,
  useDeleteIssueLabel,
  useUpdateIssueLabel,
} from '@/hooks/queries/issues'

interface LabelTagProps {
  label: IssueLabel
}

/** A colored marker keeps the label text legible regardless of the chosen color. */
export function LabelTag({ label }: LabelTagProps) {
  return (
    <ChipTag variant='gray' className='max-w-full'>
      <span className='size-2 shrink-0 rounded-full' style={{ backgroundColor: label.color }} />
      <OverflowText label={label.name} className='text-caption' />
    </ChipTag>
  )
}

interface LabelManagerProps {
  workspaceId: string
  labels: IssueLabel[]
  onClose: () => void
}

/** Manage the workspace's reusable labels independently of a single issue's selection. */
export function LabelManager({ workspaceId, labels, onClose }: LabelManagerProps) {
  const [editing, setEditing] = useState<IssueLabel | 'new' | null>(null)
  const [deleting, setDeleting] = useState<IssueLabel | null>(null)
  const remove = useDeleteIssueLabel(workspaceId)
  if (editing) {
    return (
      <LabelEditor
        workspaceId={workspaceId}
        label={editing === 'new' ? undefined : editing}
        onClose={() => setEditing(null)}
      />
    )
  }
  if (deleting) {
    return (
      <ChipConfirmModal
        open
        title='Delete label?'
        text={`This removes “${deleting.name}” from every issue in this workspace.`}
        onOpenChange={() => setDeleting(null)}
        confirm={{
          label: 'Delete',
          pending: remove.isPending,
          onClick: () => remove.mutate(deleting.id, { onSuccess: () => setDeleting(null) }),
        }}
      >
        <ChipModalError>{remove.error?.message}</ChipModalError>
      </ChipConfirmModal>
    )
  }
  return (
    <ChipModal open onOpenChange={onClose} srTitle='Manage labels' size='sm'>
      <ChipModalHeader icon={TagIcon} onClose={onClose}>
        Manage labels
      </ChipModalHeader>
      <ChipModalBody>
        <ul className='divide-y divide-[var(--border)] px-2'>
          {labels.map((label) => (
            <li key={label.id} className='flex items-center gap-1 py-1'>
              <div className='min-w-0 flex-1'>
                <LabelTag label={label} />
              </div>
              <Chip
                leftIcon={Pencil}
                aria-label={`Edit ${label.name}`}
                onClick={() => setEditing(label)}
              />
              <Chip
                leftIcon={Trash}
                aria-label={`Delete ${label.name}`}
                onClick={() => {
                  remove.reset()
                  setDeleting(label)
                }}
              />
            </li>
          ))}
        </ul>
        {!labels.length && (
          <p className='px-2 text-small text-[var(--text-muted)]'>No labels yet</p>
        )}
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        cancelLabel='Done'
        primaryAction={{ label: 'New label', onClick: () => setEditing('new') }}
      />
    </ChipModal>
  )
}

interface LabelEditorProps {
  workspaceId: string
  label?: IssueLabel
  onClose: () => void
}

function LabelEditor({ workspaceId, label, onClose }: LabelEditorProps) {
  const [name, setName] = useState(label?.name ?? '')
  const [color, setColor] = useState(label?.color ?? '#3b82f6')
  const create = useCreateIssueLabel(workspaceId)
  const update = useUpdateIssueLabel(workspaceId)
  const mutation = label ? update : create
  const title = label ? 'Edit label' : 'New label'

  function save() {
    const data = { name: name.trim(), color }
    if (label) update.mutate({ labelId: label.id, data }, { onSuccess: onClose })
    else create.mutate(data, { onSuccess: onClose })
  }

  return (
    <ChipModal
      open
      onOpenChange={onClose}
      srTitle={title}
      size='sm'
      dismissDisabled={mutation.isPending}
    >
      <ChipModalHeader icon={TagIcon} onClose={onClose}>
        {title}
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          title='Name'
          required
          maxLength={64}
          value={name}
          onChange={setName}
          disabled={mutation.isPending}
        />
        <ChipModalField type='custom' title='Color'>
          <label className='flex w-fit items-center gap-2 text-small text-[var(--text-body)]'>
            <input
              aria-label='Label color'
              type='color'
              value={color}
              onChange={(event) => setColor(event.target.value)}
              disabled={mutation.isPending}
              className='size-8 cursor-pointer'
            />
            {color}
          </label>
        </ChipModalField>
        <ChipModalError>{mutation.error?.message}</ChipModalError>
      </ChipModalBody>
      <ChipModalFooter
        onCancel={onClose}
        primaryAction={{
          label: label ? 'Save' : 'Create label',
          onClick: save,
          disabled: !name.trim() || mutation.isPending,
        }}
      />
    </ChipModal>
  )
}
