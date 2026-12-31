import { defineWorkspaceOperation } from '@/lib/core/application/workspace-operation'

const ISSUE_ACCESS = {
  principalKinds: [
    'session',
    'personal_api_key',
    'oauth_access_token',
    'workspace_api_key',
    'delegated',
  ],
  workspaceApiKey: 'allow',
} as const
const CHAT_ACCESS = {
  delegatedServices: ['executor', 'copilot'],
  // Issues contain no material from a provenance-bearing store.
  contentDelivery: 'none',
} as const
const READ = {
  ...ISSUE_ACCESS,
  ...CHAT_ACCESS,
  minimumRole: 'read',
  oauthScope: 'api:read',
} as const
const WRITE_ACCESS = { ...ISSUE_ACCESS, minimumRole: 'write', oauthScope: 'api:write' } as const
const WRITE = { ...WRITE_ACCESS, ...CHAT_ACCESS } as const
const LABEL_WRITE = { ...WRITE_ACCESS, delegatedServices: ['executor'] } as const

/** Workspace issues are independent of the Project-wide Issues permission. */
export const issueOperations = {
  // permission-group-exempt: workspace readers can browse this workspace's issues.
  list: defineWorkspaceOperation({ id: 'issues.list', capability: 'none', ...READ }),
  // permission-group-exempt: workspace readers can view issue details and discussion.
  get: defineWorkspaceOperation({ id: 'issues.get', capability: 'none', ...READ }),
  // permission-group-exempt: creating a workspace issue requires workspace write access.
  create: defineWorkspaceOperation({ id: 'issues.create', capability: 'none', ...WRITE }),
  // permission-group-exempt: editing a workspace issue requires workspace write access.
  update: defineWorkspaceOperation({ id: 'issues.update', capability: 'none', ...WRITE }),
  // permission-group-exempt: deleting a workspace issue requires workspace write access.
  delete: defineWorkspaceOperation({ id: 'issues.delete', capability: 'none', ...WRITE }),
  // permission-group-exempt: commenting on a workspace issue requires workspace write access.
  addComment: defineWorkspaceOperation({
    id: 'issues.comments.create',
    capability: 'none',
    ...WRITE,
  }),
  // permission-group-exempt: creating a workspace label requires workspace write access.
  createLabel: defineWorkspaceOperation({
    id: 'issues.labels.create',
    capability: 'none',
    ...LABEL_WRITE,
  }),
  // permission-group-exempt: editing a workspace label requires workspace write access.
  updateLabel: defineWorkspaceOperation({
    id: 'issues.labels.update',
    capability: 'none',
    ...LABEL_WRITE,
  }),
  // permission-group-exempt: deleting a workspace label requires workspace write access.
  deleteLabel: defineWorkspaceOperation({
    id: 'issues.labels.delete',
    capability: 'none',
    ...LABEL_WRITE,
  }),
} as const
