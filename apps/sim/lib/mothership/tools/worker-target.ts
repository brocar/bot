import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { ToolExecutionContext } from '@/lib/mothership/tool-executor/types'
import { withWorkerTarget } from '@/lib/workers/target'

export type WorkbenchTargetRunner = <T>(execute: () => T) => T

/** Bind only workbench operations, never unrelated commands or nested workflow execution. */
export function createWorkbenchTarget(context: ToolExecutionContext): WorkbenchTargetRunner {
  const { workerId, workerDirectory, workspaceId, userId } = context
  if (workerDirectory !== undefined && !workerId) {
    throw new OrchestrationError('validation', 'workerDirectory requires workerId')
  }
  if (!workerId) return (execute) => execute()
  if (
    !workspaceId ||
    !userId ||
    context.organizationId ||
    context.chatOrganizationId ||
    context.workflowId ||
    context.requestMode !== 'agent'
  ) {
    throw new OrchestrationError('forbidden', 'Worker execution requires a workspace agent scope')
  }
  return (execute) => withWorkerTarget({ workspaceId, userId, workerId, workerDirectory }, execute)
}
