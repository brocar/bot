import { Chip } from '@sim/emcn'
import { ChevronLeft, ChevronRight } from '@sim/emcn/icons'

interface IssuePagerProps {
  page: number
  hasMore: boolean
  onChange: (page: number) => void
}

/** Next and previous pages without assuming a total count. */
export function IssuePager({ page, hasMore, onChange }: IssuePagerProps) {
  if (page === 1 && !hasMore) return null
  return (
    <nav aria-label='Issue pages' className='flex items-center justify-center gap-2 py-2'>
      <Chip leftIcon={ChevronLeft} disabled={page === 1} onClick={() => onChange(page - 1)}>
        Previous
      </Chip>
      <span className='text-small text-[var(--text-muted)]'>Page {page}</span>
      <Chip rightIcon={ChevronRight} disabled={!hasMore} onClick={() => onChange(page + 1)}>
        Next
      </Chip>
    </nav>
  )
}
