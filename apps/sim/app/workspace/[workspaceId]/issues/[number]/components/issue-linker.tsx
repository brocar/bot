import { useState } from 'react'
import {
  Chip,
  ChipModal,
  ChipModalBody,
  ChipModalError,
  ChipModalField,
  ChipModalHeader,
  Loader,
  OverflowText,
} from '@sim/emcn'
import { Link } from '@sim/emcn/icons'
import type { Issue } from '@/lib/api/contracts/issues'
import { SEARCH_DEBOUNCE_MS } from '@/lib/url-state'
import { IssuePager } from '@/app/workspace/[workspaceId]/issues/components'
import { useIssues, useUpdateIssue } from '@/hooks/queries/issues'
import { useSearchFilterValue } from '@/hooks/use-search-filter-value'

interface IssueLinkerProps {
  workspaceId: string
  issue: Issue
  relation: 'parent' | 'child'
  onClose: () => void
}

/** Only offer unparented issues as children so linking never takes a child away from another parent. */
export function IssueLinker({ workspaceId, issue, relation, onClose }: IssueLinkerProps) {
  const [term, setTerm] = useState('')
  const [page, setPage] = useState(1)
  const search = useSearchFilterValue(term, SEARCH_DEBOUNCE_MS)
  const query = useIssues(workspaceId, { search: search.trim() || undefined, page, limit: 10 })
  const update = useUpdateIssue(workspaceId)
  const parent = relation === 'parent'
  const title = parent ? 'Set parent issue' : 'Add existing sub-issue'
  const candidates = query.data?.issues.filter(
    (candidate) =>
      candidate.number !== issue.number &&
      candidate.number !== issue.parentNumber &&
      (parent ? candidate.parentNumber !== issue.number : !candidate.parentNumber)
  )

  function link(candidate: Issue) {
    update.mutate(
      {
        number: parent ? issue.number : candidate.number,
        data: { parentNumber: parent ? candidate.number : issue.number },
      },
      { onSuccess: onClose }
    )
  }

  return (
    <ChipModal open onOpenChange={onClose} srTitle={title} dismissDisabled={update.isPending}>
      <ChipModalHeader icon={Link} onClose={onClose}>
        {title}
      </ChipModalHeader>
      <ChipModalBody>
        <ChipModalField
          type='input'
          inputType='search'
          title='Search issues'
          placeholder='Title or #number'
          maxLength={256}
          submitOnEnter={false}
          value={term}
          disabled={update.isPending}
          onChange={(value) => {
            setTerm(value)
            setPage(1)
          }}
        />
        <div className='flex flex-col gap-1 px-2'>
          {query.isError ? (
            <>
              <ChipModalError>{query.error.message}</ChipModalError>
              <Chip onClick={() => void query.refetch()}>Retry</Chip>
            </>
          ) : query.isPending || term.trim() !== search.trim() ? (
            <Loader />
          ) : (
            <>
              {candidates?.length ? (
                candidates.map((candidate) => (
                  <Chip
                    key={candidate.id}
                    fullWidth
                    disabled={update.isPending}
                    onClick={() => link(candidate)}
                  >
                    <OverflowText
                      label={`#${candidate.number} ${candidate.title}`}
                      className='max-w-full'
                    />
                  </Chip>
                ))
              ) : (
                <p className='text-small text-[var(--text-muted)]'>
                  No eligible issues on this page
                </p>
              )}
              <IssuePager page={page} hasMore={query.data.hasMore} onChange={setPage} />
            </>
          )}
        </div>
        <ChipModalError>{update.error?.message}</ChipModalError>
      </ChipModalBody>
    </ChipModal>
  )
}
