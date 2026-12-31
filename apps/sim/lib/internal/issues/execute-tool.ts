import { createLogger } from '@sim/logger'
import { z } from 'zod'
import {
  issueCommentInputSchema,
  issueFiltersSchema,
  issueInputSchema,
  issuePatchSchema,
  issueSchema,
} from '@/lib/api/contracts/issues'
import { getValidationErrorMessage } from '@/lib/api/server'
import { internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { durableSecretProvenanceFromRegistry } from '@/lib/execution/durable-secret-provenance'
import { createExecutorPrincipalFromExecutionContext } from '@/lib/internal/principals/executor'
import {
  classifyInternalToolIdentityFault,
  internalToolIdentityFaultMessage,
  internalToolIdentityFaultStatus,
} from '@/lib/internal/tool-operations/identity-faults'
import type { InternalToolOperationHandler } from '@/lib/internal/tool-operations/types'
import {
  addIssueCommentUseCase,
  createIssueUseCase,
  deleteIssueUseCase,
  getIssueUseCase,
  ISSUE_DELEGATION_AUDIENCE,
  listIssuesUseCase,
  updateIssueUseCase,
} from '@/lib/issues/application'

const logger = createLogger('IssuesInternalOperation')
const targetSchema = z.strictObject({ number: issueSchema.shape.number })
const updateSchema = targetSchema.extend({ data: issuePatchSchema })
const commentSchema = issueCommentInputSchema.extend(targetSchema.shape)

function success(output: unknown) {
  return Response.json({ success: true, output })
}

/** Issue content has no durable secret sidecar, so only verified secret-free writes are safe. */
export const executeIssuesTool: InternalToolOperationHandler = async (request) => {
  const { context, signal, toolId, input } = request
  signal?.throwIfAborted()
  try {
    const principal = await createExecutorPrincipalFromExecutionContext({
      context,
      audience: ISSUE_DELEGATION_AUDIENCE,
    })
    signal?.throwIfAborted()
    const { workspaceId } = principal
    if (toolId === 'issues_create' || toolId === 'issues_update' || toolId === 'issues_comment') {
      const provenance = durableSecretProvenanceFromRegistry(
        context.resolvedSecretTraceRegistry,
        input
      )
      if (provenance.status !== 'exact' || provenance.entries.length > 0) {
        return Response.json(
          { error: 'Issue content must be free of resolved secrets' },
          { status: 400 }
        )
      }
    }

    switch (toolId) {
      case 'issues_list': {
        const filters = issueFiltersSchema.parse(input)
        return success(
          await listIssuesUseCase.execute({ principal, input: { workspaceId, filters } })
        )
      }
      case 'issues_get': {
        const { number } = targetSchema.parse(input)
        return success(await getIssueUseCase.execute({ principal, input: { workspaceId, number } }))
      }
      case 'issues_create': {
        const data = issueInputSchema.parse(input)
        const issue = await createIssueUseCase.execute({ principal, input: { workspaceId, data } })
        return success({ issue })
      }
      case 'issues_update': {
        const { number, data } = updateSchema.parse(input)
        const issue = await updateIssueUseCase.execute({
          principal,
          input: { workspaceId, number, data },
        })
        return success({ issue })
      }
      case 'issues_delete': {
        const { number } = targetSchema.parse(input)
        return success(
          await deleteIssueUseCase.execute({ principal, input: { workspaceId, number } })
        )
      }
      case 'issues_comment': {
        const { number, body } = commentSchema.parse(input)
        const comment = await addIssueCommentUseCase.execute({
          principal,
          input: { workspaceId, number, body },
        })
        return success({ comment })
      }
      default:
        return Response.json({ error: 'Unsupported Issues operation' }, { status: 400 })
    }
  } catch (error) {
    signal?.throwIfAborted()
    const fault = classifyInternalToolIdentityFault(error)
    if (fault) {
      return Response.json(
        { error: internalToolIdentityFaultMessage(fault) },
        { status: internalToolIdentityFaultStatus(fault) }
      )
    }
    if (error instanceof z.ZodError) {
      return Response.json(
        { error: getValidationErrorMessage(error, 'Invalid issue input') },
        { status: 400 }
      )
    }
    const projected = internalOrchestrationErrorPolicy.project(error)
    if (projected) {
      return Response.json(projected.body, { status: projected.status, headers: projected.headers })
    }
    logger.error('Issue operation failed', { error, requestId: request.requestId, toolId })
    return Response.json({ error: 'Issue operation failed' }, { status: 500 })
  }
}
