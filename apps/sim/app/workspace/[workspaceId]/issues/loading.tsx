'use client'

import { ListChecks } from '@sim/emcn/icons'
import { ResourceChromeFallback } from '@/app/workspace/[workspaceId]/components/resource/components/resource-chrome-fallback'

export default function IssuesLoading() {
  return <ResourceChromeFallback icon={ListChecks} title='Issues' />
}
