'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import type { ContractJsonResponse } from '@/lib/api/contracts/types'
import {
  issueWorkerEnrollmentContract,
  listWorkersContract,
  revokeWorkerDeviceContract,
  revokeWorkerEnrollmentContract,
} from '@/lib/api/contracts/workers'
import { useDeploymentShape } from '@/lib/core/config/deployment-shape'

const workerKeys = {
  all: ['workers'] as const,
  lists: () => [...workerKeys.all, 'list'] as const,
  list: (workspaceId: string, cursor: string) =>
    [...workerKeys.lists(), workspaceId, cursor] as const,
}

const WORKER_LIST_STALE_TIME = 10_000
const WORKER_POLL_INTERVAL = 15_000
type WorkerEnrollment = ContractJsonResponse<typeof issueWorkerEnrollmentContract>

/** Polls inventory and presence while mounted, without background-tab polling. */
export function useWorkers(workspaceId: string, cursor: string, enabled = true) {
  const { workersEnabled } = useDeploymentShape()
  return useQuery({
    queryKey: workerKeys.list(workspaceId, cursor),
    queryFn: ({ signal }) =>
      requestJson(listWorkersContract, {
        params: { id: workspaceId },
        query: { limit: 50, cursor: cursor || undefined },
        signal,
      }),
    enabled: Boolean(workersEnabled) && Boolean(workspaceId) && enabled,
    staleTime: WORKER_LIST_STALE_TIME,
    refetchInterval: WORKER_POLL_INTERVAL,
    refetchIntervalInBackground: false,
    retry: false,
  })
}

interface UseIssueWorkerEnrollmentOptions {
  onIssued: (enrollment: WorkerEnrollment) => void
}

/** Delivers the one-time secret directly to transient UI, never to mutation data or variables. */
export function useIssueWorkerEnrollment({ onIssued }: UseIssueWorkerEnrollmentOptions) {
  const { workersEnabled } = useDeploymentShape()
  return useMutation({
    mutationFn: async ({ workspaceId, signal }: { workspaceId: string; signal: AbortSignal }) => {
      if (!workersEnabled) throw new Error('Workers are disabled.')
      try {
        const enrollment = await requestJson(issueWorkerEnrollmentContract, {
          params: { id: workspaceId },
          body: {},
          signal,
        })
        if (!signal.aborted) onIssued(enrollment)
      } catch {
        // A contract-validation error can retain the response body containing the one-time code.
        throw new Error(
          'Could not generate an enrollment code. Try again; any unseen code expires in ten minutes.'
        )
      }
    },
    retry: false,
    gcTime: 0,
  })
}

/** Revokes only the unused enrollment currently held by the join dialog. */
export function useRevokeWorkerEnrollment() {
  const { workersEnabled } = useDeploymentShape()
  return useMutation({
    mutationFn: ({ workspaceId, enrollmentId }: { workspaceId: string; enrollmentId: string }) => {
      if (!workersEnabled) throw new Error('Workers are disabled.')
      return requestJson(revokeWorkerEnrollmentContract, {
        params: { id: workspaceId, enrollmentId },
      })
    },
    retry: false,
  })
}

/** Reconciles every cached inventory page after device revocation. */
export function useRevokeWorkerDevice() {
  const queryClient = useQueryClient()
  const { workersEnabled } = useDeploymentShape()
  return useMutation({
    mutationFn: ({ workspaceId, workerId }: { workspaceId: string; workerId: string }) => {
      if (!workersEnabled) throw new Error('Workers are disabled.')
      return requestJson(revokeWorkerDeviceContract, { params: { id: workspaceId, workerId } })
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: workerKeys.lists() }),
    retry: false,
  })
}
