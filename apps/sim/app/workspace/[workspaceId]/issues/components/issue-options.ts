import type { Issue } from '@/lib/api/contracts/issues'

export const STATUS_LABELS = {
  open: 'Open',
  in_progress: 'In progress',
  done: 'Done',
} satisfies Record<Issue['status'], string>

export const PRIORITY_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
} satisfies Record<NonNullable<Issue['priority']>, string>

export const STATUS_OPTIONS = Object.entries(STATUS_LABELS).map(([value, label]) => ({
  value,
  label,
}))
