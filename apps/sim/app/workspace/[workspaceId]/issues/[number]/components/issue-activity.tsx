import { type ComponentProps, useState } from 'react'
import { Chip, ChipTextarea } from '@sim/emcn'
import { formatRelativeTime } from '@sim/utils/formatting'
import { defaultRehypePlugins, Streamdown } from 'streamdown'
import type { IssueDetail } from '@/lib/api/contracts/issues'
import { useAddIssueComment } from '@/hooks/queries/issues'

const REHYPE_PLUGINS = [defaultRehypePlugins.sanitize, defaultRehypePlugins.harden]
const COMPONENTS = {
  img: ({ alt }: ComponentProps<'img'>) => <>{alt}</>,
}

interface IssueMarkdownProps {
  children: string
}

/** Render user Markdown without parsing raw HTML or fetching remote images. */
export function IssueMarkdown({ children }: IssueMarkdownProps) {
  return (
    <Streamdown
      mode='static'
      controls={false}
      components={COMPONENTS}
      rehypePlugins={REHYPE_PLUGINS}
      className='min-w-0 text-sm wrap-anywhere text-[var(--text-body)]'
    >
      {children}
    </Streamdown>
  )
}

interface IssueActivityProps {
  workspaceId: string
  detail: IssueDetail
  names: Map<string, string>
  canEdit: boolean
}

/** Merge the two independently bounded histories into one chronological conversation. */
export function IssueActivity({ workspaceId, detail, names, canEdit }: IssueActivityProps) {
  const entries = [
    ...detail.activity.map((entry) => ({ ...entry, comment: false })),
    ...detail.comments.map((entry) => ({ ...entry, comment: true })),
  ].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  return (
    <section className='flex min-w-0 flex-col gap-4 border-t border-[var(--border)] pt-5'>
      <h2 className='text-base'>Activity</h2>
      {detail.activityTruncated && (
        <p className='text-small text-[var(--text-muted)]'>Showing the latest 100 changes.</p>
      )}
      {detail.commentsTruncated && (
        <p className='text-small text-[var(--text-muted)]'>Showing the latest 100 comments.</p>
      )}
      <ol className='flex flex-col gap-4'>
        {entries.map((entry) => (
          <li key={`${entry.comment}:${entry.id}`} className='min-w-0'>
            <div className='flex flex-wrap items-baseline gap-x-1 text-small wrap-anywhere text-[var(--text-muted)]'>
              <span className='text-[var(--text-body)]'>
                {entry.userId ? (names.get(entry.userId) ?? 'Unknown member') : 'System'}
              </span>
              {entry.comment ? 'commented' : entry.body}
              <time
                dateTime={entry.createdAt}
                title={new Date(entry.createdAt).toLocaleString()}
                className='text-caption'
              >
                {formatRelativeTime(entry.createdAt)}
              </time>
            </div>
            {entry.comment && (
              <div className='mt-2 rounded-xl border border-[var(--border)] p-3'>
                <IssueMarkdown>{entry.body}</IssueMarkdown>
              </div>
            )}
          </li>
        ))}
      </ol>
      {canEdit && <CommentForm workspaceId={workspaceId} number={detail.issue.number} />}
    </section>
  )
}

interface CommentFormProps {
  workspaceId: string
  number: number
}

function CommentForm({ workspaceId, number }: CommentFormProps) {
  const [body, setBody] = useState('')
  const comment = useAddIssueComment(workspaceId)
  return (
    <form
      className='flex flex-col items-end gap-2'
      onSubmit={(event) => {
        event.preventDefault()
        if (body.trim() && !comment.isPending) {
          comment.mutate({ number, body }, { onSuccess: () => setBody('') })
        }
      }}
    >
      <ChipTextarea
        aria-label='Comment'
        placeholder='Write a comment in Markdown...'
        rows={4}
        maxLength={20000}
        resizable
        value={body}
        onChange={(event) => setBody(event.target.value)}
        disabled={comment.isPending}
      />
      {comment.error && (
        <p role='alert' className='text-small text-[var(--text-error)]'>
          {comment.error.message}
        </p>
      )}
      <Chip type='submit' variant='primary' disabled={!body.trim() || comment.isPending}>
        {comment.isPending ? 'Posting...' : 'Comment'}
      </Chip>
    </form>
  )
}
