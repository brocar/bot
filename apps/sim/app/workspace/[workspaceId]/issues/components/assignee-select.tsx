import { Chip, ChipSelect } from '@sim/emcn'
import { useWorkspaceMembersQuery } from '@/hooks/queries/workspace'

interface AssigneeSelectProps {
  workspaceId: string
  value?: string | null
  onChange: (value: string | null) => void
  filter?: boolean
  disabled?: boolean
}

/** Single workspace member, or no assignment (no restriction in the list filter). */
export function AssigneeSelect({
  workspaceId,
  value,
  onChange,
  filter,
  disabled,
}: AssigneeSelectProps) {
  const members = useWorkspaceMembersQuery(workspaceId)
  if (members.isError) {
    return <Chip onClick={() => void members.refetch()}>Retry loading members</Chip>
  }
  const empty = filter ? 'All assignees' : 'Unassigned'
  return (
    <ChipSelect
      aria-label='Assignee'
      fullWidth
      searchable
      searchPlaceholder='Search teammates...'
      disabled={disabled || members.isPending}
      value={value ?? ''}
      placeholder={members.isPending ? 'Loading...' : value ? 'Unknown member' : empty}
      options={[
        { value: '', label: empty },
        ...(members.data ?? []).map(({ userId, name }) => ({ value: userId, label: name })),
      ]}
      onChange={(id) => onChange(id || null)}
    />
  )
}
