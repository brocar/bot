import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { issueNumberSchema } from '@/lib/api/contracts/issues'
import { IssueView } from '@/app/workspace/[workspaceId]/issues/[number]/issue-view'

export const metadata: Metadata = { title: 'Issue', robots: { index: false } }

interface IssuePageProps {
  params: Promise<{ workspaceId: string; number: string }>
}

export default async function IssuePage({ params }: IssuePageProps) {
  const { workspaceId, number } = await params
  const parsed = issueNumberSchema.safeParse(number)
  if (!parsed.success || String(parsed.data) !== number) notFound()
  return (
    <IssueView key={`${workspaceId}:${number}`} workspaceId={workspaceId} number={parsed.data} />
  )
}
