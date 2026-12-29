import { defineOperation } from '@/lib/core/application/operation'
import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'

/** Bearer-scoped device operations carry no human workspace role or tool permission. */
export const workerDeviceOperations = {
  // permission-group-exempt: an enrollment bearer admits exactly one device, not a human or tool action
  redeem: defineOperation({
    id: 'workers.enrollments.redeem',
    principalKinds: ['worker_enrollment'],
    capability: 'none',
  }),
  // permission-group-exempt: a device may inspect only its own live identity, not workspace resources
  identity: defineOperation({
    id: 'workers.identity.get',
    principalKinds: ['worker_device'],
    capability: 'none',
  }),
  // audit-exempt: periodic liveness and advertised support are telemetry, not enrollment, authority or execution changes
  // permission-group-exempt: device presence reports only its own liveness and advertised support, never human or tool authority
  heartbeat: defineOperation({
    id: 'workers.heartbeat',
    principalKinds: ['worker_device'],
    capability: 'none',
  }),
  // permission-group-exempt: workspace readers may inspect device inventory without gaining execution authority
  list: defineWorkspaceOperation({
    id: 'workers.list',
    minimumRole: 'read',
    workspaceApiKey: 'deny',
    principalKinds: ['session'],
    capability: 'none',
  }),
  // permission-group-exempt: withdrawing a device is current-admin workspace administration, independent of tool capabilities
  revoke: defineWorkspaceOperation({
    id: 'workers.revoke',
    minimumRole: 'admin',
    workspaceApiKey: 'deny',
    principalKinds: ['session'],
    capability: 'none',
  }),
}

/** Session-only device admission administration, separate from authority to execute tools. */
export const workerEnrollmentOperations = {
  // permission-group-exempt: admitting a device is workspace administration, gated by the current admin role rather than a tool or module capability
  issue: defineWorkspaceOperation({
    id: 'workers.enrollments.issue',
    minimumRole: 'admin',
    workspaceApiKey: 'deny',
    principalKinds: ['session'],
    capability: 'none',
  }),
  // permission-group-exempt: invalidating device admission is workspace administration and must not depend on an integration capability
  revoke: defineWorkspaceOperation({
    id: 'workers.enrollments.revoke',
    minimumRole: 'admin',
    workspaceApiKey: 'deny',
    principalKinds: ['session'],
    capability: 'none',
  }),
}
