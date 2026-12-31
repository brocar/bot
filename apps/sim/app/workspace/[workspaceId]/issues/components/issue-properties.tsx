import { useState } from 'react'
import { Chip, ChipDatePicker, ChipModalField, ChipSelect } from '@sim/emcn'
import { X } from '@sim/emcn/icons'
import {
  type IssueLabel,
  type IssuePatch,
  issuePrioritySchema,
  issueStatusSchema,
} from '@/lib/api/contracts/issues'
import { AssigneeSelect } from '@/app/workspace/[workspaceId]/issues/components/assignee-select'
import {
  LabelManager,
  LabelTag,
} from '@/app/workspace/[workspaceId]/issues/components/issue-labels'
import {
  PRIORITY_LABELS,
  STATUS_OPTIONS,
} from '@/app/workspace/[workspaceId]/issues/components/issue-options'

const PRIORITY_OPTIONS = [
  { value: '', label: 'No priority' },
  ...Object.entries(PRIORITY_LABELS).map(([value, label]) => ({ value, label })),
]

interface IssuePropertiesProps {
  workspaceId: string
  labels: IssueLabel[]
  value: IssuePatch
  onChange: (patch: IssuePatch) => void
  disabled: boolean
  readOnly?: boolean
  inModal?: boolean
}

/** The same property controls edit a new issue draft or patch one saved field at a time. */
export function IssueProperties({
  workspaceId,
  labels,
  value,
  onChange,
  disabled,
  readOnly,
  inModal,
}: IssuePropertiesProps) {
  const [managing, setManaging] = useState(false)
  const labelIds = value.labelIds ?? []
  const selectedIds = new Set(labelIds)
  const selected = labels.filter((label) => selectedIds.has(label.id))
  const locked = disabled || readOnly
  return (
    <>
      <ChipModalField type='custom' title='Status' flush={!inModal}>
        <ChipSelect
          aria-label='Status'
          fullWidth
          options={STATUS_OPTIONS}
          value={value.status ?? 'open'}
          disabled={locked}
          onChange={(status) => onChange({ status: issueStatusSchema.parse(status) })}
        />
      </ChipModalField>
      <ChipModalField type='custom' title='Priority' flush={!inModal}>
        <ChipSelect
          aria-label='Priority'
          fullWidth
          options={PRIORITY_OPTIONS}
          value={value.priority ?? ''}
          placeholder='No priority'
          disabled={locked}
          onChange={(priority) =>
            onChange({ priority: priority ? issuePrioritySchema.parse(priority) : null })
          }
        />
      </ChipModalField>
      <ChipModalField type='custom' title='Assignee' flush={!inModal}>
        <AssigneeSelect
          workspaceId={workspaceId}
          value={value.assigneeId}
          disabled={locked}
          onChange={(assigneeId) => onChange({ assigneeId })}
        />
      </ChipModalField>
      <ChipModalField type='custom' title='Due date' flush={!inModal}>
        <div className='flex items-center gap-1'>
          <ChipDatePicker
            fullWidth
            value={value.dueDate ?? ''}
            disabled={locked}
            placeholder='No due date'
            onChange={(dueDate) => onChange({ dueDate: dueDate || null })}
          />
          {value.dueDate && !readOnly && (
            <Chip
              aria-label='Clear due date'
              leftIcon={X}
              disabled={disabled}
              onClick={() => onChange({ dueDate: null })}
            />
          )}
        </div>
      </ChipModalField>
      <div className='col-span-full min-w-0'>
        <ChipModalField
          type='custom'
          title='Labels'
          flush={!inModal}
          titleActions={
            !readOnly && (
              <Chip disabled={disabled} onClick={() => setManaging(true)}>
                Manage labels
              </Chip>
            )
          }
        >
          {!readOnly && labels.length > 0 && (
            <ChipSelect
              aria-label='Labels'
              fullWidth
              multiSelect
              searchable
              displayLabel={selected.length ? 'Edit labels' : 'Select labels'}
              searchPlaceholder='Search labels...'
              options={labels.map(({ id, name }) => ({ value: id, label: name, disabled }))}
              multiSelectValues={labelIds}
              onMultiSelectChange={(ids) => onChange({ labelIds: ids })}
              disabled={disabled}
            />
          )}
          {selected.length ? (
            <div className='flex flex-wrap gap-1'>
              {selected.map((label) => (
                <LabelTag key={label.id} label={label} />
              ))}
            </div>
          ) : (
            (readOnly || !labels.length) && (
              <span className='text-small text-[var(--text-muted)]'>No labels</span>
            )
          )}
        </ChipModalField>
      </div>
      {managing && (
        <LabelManager
          workspaceId={workspaceId}
          labels={labels}
          onClose={() => setManaging(false)}
        />
      )}
    </>
  )
}
