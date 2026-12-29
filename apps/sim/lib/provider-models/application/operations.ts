import { defineOperation } from '@/lib/core/application/operation'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'

export const providerModelOperations = {
  // permission-group-exempt: deployment model discovery exposes no credentials or workspace resources; execution enforces model access.
  listDeploymentOmniRoute: defineOperation({
    id: 'provider_models.omniroute.deployment.list',
    capability: 'none',
    principalKinds: ['session'],
  }),
  // permission-group-exempt: lists the models a workspace's own provider key can reach; running a model is gated where it executes.
  list: defineWorkspaceOperation({
    id: 'provider_models.list',
    minimumRole: 'read',
    capability: 'none',
    workspaceApiKey: 'deny',
    principalKinds: ['session'],
  }),
} as const
