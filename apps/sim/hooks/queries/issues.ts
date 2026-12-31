'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  addIssueCommentContract,
  createIssueContract,
  createIssueLabelContract,
  deleteIssueContract,
  deleteIssueLabelContract,
  getIssueContract,
  type IssueFilters,
  type IssueInput,
  type IssueLabelInput,
  type IssuePatch,
  listIssuesContract,
  updateIssueContract,
  updateIssueLabelContract,
} from '@/lib/api/contracts/issues'

const issueKeys = {
  all: ['issues'] as const,
  workspace: (workspaceId: string) => [...issueKeys.all, workspaceId] as const,
  list: (workspaceId: string, filters: IssueFilters) =>
    [...issueKeys.workspace(workspaceId), 'list', filters] as const,
  detail: (workspaceId: string, number: number) =>
    [...issueKeys.workspace(workspaceId), 'detail', number] as const,
}

// Returning from Chat or a workflow can reveal changes made outside this query cache.
const ISSUE_STALE_TIME = 0

/** Filter a workspace's issues and return the labels available for filtering. */
export function useIssues(workspaceId: string, filters: IssueFilters = {}, enabled = true) {
  return useQuery({
    queryKey: issueKeys.list(workspaceId, filters),
    queryFn: ({ signal }) =>
      requestJson(listIssuesContract, { params: { id: workspaceId }, query: filters, signal }),
    staleTime: ISSUE_STALE_TIME,
    enabled: Boolean(workspaceId) && enabled,
  })
}

/** Resolve a workspace-local issue number with its children and timeline. */
export function useIssue(workspaceId: string, number: number) {
  return useQuery({
    queryKey: issueKeys.detail(workspaceId, number),
    queryFn: ({ signal }) =>
      requestJson(getIssueContract, { params: { id: workspaceId, number }, signal }),
    staleTime: ISSUE_STALE_TIME,
    enabled: Boolean(workspaceId) && Number.isSafeInteger(number) && number > 0,
  })
}

function useIssueMutation<T, R>(workspaceId: string, mutationFn: (input: T) => Promise<R>) {
  const client = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: () => client.invalidateQueries({ queryKey: issueKeys.workspace(workspaceId) }),
  })
}

/** Create a top-level issue or a child. */
export function useCreateIssue(id: string) {
  return useIssueMutation(id, (body: IssueInput) =>
    requestJson(createIssueContract, { params: { id }, body })
  )
}

/** Apply a partial edit and invalidate affected parent details. */
export function useUpdateIssue(id: string) {
  return useIssueMutation(id, ({ number, data }: { number: number; data: IssuePatch }) =>
    requestJson(updateIssueContract, { params: { id, number }, body: data })
  )
}

/** Delete an issue without deleting its children. */
export function useDeleteIssue(id: string) {
  return useIssueMutation(id, (number: number) =>
    requestJson(deleteIssueContract, { params: { id, number } })
  )
}

/** Add a comment to an issue timeline. */
export function useAddIssueComment(id: string) {
  return useIssueMutation(id, ({ number, body }: { number: number; body: string }) =>
    requestJson(addIssueCommentContract, { params: { id, number }, body: { body } })
  )
}

/** Create a reusable workspace label. */
export function useCreateIssueLabel(id: string) {
  return useIssueMutation(id, (body: IssueLabelInput) =>
    requestJson(createIssueLabelContract, { params: { id }, body })
  )
}

/** Change a label everywhere it is used. */
export function useUpdateIssueLabel(id: string) {
  return useIssueMutation(id, ({ labelId, data }: { labelId: string; data: IssueLabelInput }) =>
    requestJson(updateIssueLabelContract, { params: { id, labelId }, body: data })
  )
}

/** Remove a label from the workspace and its issues. */
export function useDeleteIssueLabel(id: string) {
  return useIssueMutation(id, (labelId: string) =>
    requestJson(deleteIssueLabelContract, { params: { id, labelId } })
  )
}
