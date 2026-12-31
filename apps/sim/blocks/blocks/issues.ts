import { ListChecks } from '@sim/emcn/icons'
import type { BlockConfig } from '@/blocks/types'
import { mapperOperation, parseOptionalJsonInput, parseOptionalNumberInput } from '@/blocks/utils'
import { ISSUE_ENTRY_OUTPUT, ISSUE_LABELS_OUTPUT, ISSUE_OUTPUT } from '@/tools/issues/outputs'

const WRITE_FIELDS = { field: 'operation', value: ['issues_create', 'issues_update'] }
const LIST = { field: 'operation', value: 'issues_list' }
const GET = { field: 'operation', value: 'issues_get' }
const COMMENT = { field: 'operation', value: 'issues_comment' }

export const IssuesBlock: BlockConfig = {
  type: 'issues',
  name: 'Issues',
  description: 'Manage workspace issues',
  longDescription:
    'List, read, create, update, delete, and comment on issues in the current Sim workspace. Assign issues to members, set priorities and due dates, and organize issues with labels and parent issues.',
  bgColor: '#0C0C0C',
  icon: ListChecks,
  category: 'blocks',
  canvasPresentation: {
    defaultTitle: 'Issues',
    sentences: {
      byOperation: {
        issues_list: [
          'List issues',
          { text: 'matching', field: 'search' },
          { text: 'with status', field: 'status' },
        ],
        issues_get: [{ text: 'Read issue', field: 'number', core: true }],
        issues_create: [
          { text: 'Create issue', field: 'title', core: true },
          { text: 'under issue', field: 'parentNumber' },
        ],
        issues_update: [
          { text: 'Update issue', field: 'number', core: true },
          { text: 'to status', field: 'status' },
        ],
        issues_delete: [{ text: 'Delete issue', field: 'number', core: true }],
        issues_comment: [
          { text: 'Post', field: 'body', core: true },
          { text: 'on issue', field: 'number', core: true },
        ],
      },
    },
  },
  subBlocks: [
    {
      id: 'operation',
      title: 'Operation',
      type: 'dropdown',
      options: [
        { label: 'List Issues', id: 'issues_list' },
        { label: 'Get Issue', id: 'issues_get' },
        { label: 'Create Issue', id: 'issues_create' },
        { label: 'Update Issue', id: 'issues_update' },
        { label: 'Delete Issue', id: 'issues_delete' },
        { label: 'Add Comment', id: 'issues_comment' },
      ],
      value: () => 'issues_list',
    },
    {
      id: 'number',
      title: 'Issue Number',
      type: 'short-input',
      placeholder: '42',
      condition: {
        field: 'operation',
        value: ['issues_get', 'issues_update', 'issues_delete', 'issues_comment'],
      },
      required: true,
    },
    {
      id: 'body',
      title: 'Comment',
      type: 'long-input',
      placeholder: 'Write a comment',
      condition: COMMENT,
      required: true,
    },
    {
      id: 'search',
      title: 'Search',
      type: 'short-input',
      placeholder: 'Title or issue number, e.g. #42',
      condition: LIST,
    },
    {
      id: 'title',
      title: 'Title',
      type: 'short-input',
      placeholder: 'Issue title',
      condition: WRITE_FIELDS,
      required: { field: 'operation', value: 'issues_create' },
    },
    {
      id: 'description',
      title: 'Description',
      type: 'long-input',
      placeholder: 'Describe the issue',
      condition: WRITE_FIELDS,
    },
    {
      id: 'status',
      title: 'Status',
      type: 'combobox',
      placeholder: 'Select a status',
      options: [
        { label: 'Open', id: 'open' },
        { label: 'In progress', id: 'in_progress' },
        { label: 'Done', id: 'done' },
      ],
      condition: { field: 'operation', value: ['issues_list', 'issues_create', 'issues_update'] },
    },
    {
      id: 'priority',
      title: 'Priority',
      type: 'combobox',
      placeholder: 'Select a priority',
      options: [
        { label: 'Low', id: 'low' },
        { label: 'Medium', id: 'medium' },
        { label: 'High', id: 'high' },
        { label: 'Urgent', id: 'urgent' },
      ],
      condition: WRITE_FIELDS,
    },
    {
      id: 'assigneeId',
      title: 'Assignee ID',
      type: 'short-input',
      placeholder: 'Workspace member’s user ID',
      condition: { field: 'operation', value: ['issues_list', 'issues_create', 'issues_update'] },
    },
    {
      id: 'labelIds',
      title: 'Label IDs',
      type: 'code',
      language: 'json',
      placeholder: '["label-id"]',
      condition: WRITE_FIELDS,
    },
    {
      id: 'dueDate',
      title: 'Due Date',
      type: 'short-input',
      placeholder: 'YYYY-MM-DD',
      condition: WRITE_FIELDS,
    },
    {
      id: 'parentNumber',
      title: 'Parent Issue Number',
      type: 'short-input',
      placeholder: 'Parent issue number, e.g. 7',
      condition: WRITE_FIELDS,
    },
    {
      id: 'labelId',
      title: 'Label ID',
      type: 'short-input',
      placeholder: 'Label ID from List Issues',
      condition: LIST,
    },
    {
      id: 'page',
      title: 'Page',
      type: 'short-input',
      placeholder: '1',
      condition: LIST,
      mode: 'advanced',
    },
    {
      id: 'limit',
      title: 'Issues per Page',
      type: 'short-input',
      placeholder: '50 (maximum 100)',
      condition: LIST,
      mode: 'advanced',
    },
  ],
  tools: {
    access: [
      'issues_list',
      'issues_get',
      'issues_create',
      'issues_update',
      'issues_delete',
      'issues_comment',
    ],
    config: {
      tool: (params) => params.operation || 'issues_list',
      params: (params, context) => {
        const operation = mapperOperation(params, context) || 'issues_list'
        if (operation === 'issues_list') {
          return {
            search: params.search || undefined,
            status: params.status || undefined,
            assigneeId: params.assigneeId || undefined,
            labelId: params.labelId || undefined,
            page: parseOptionalNumberInput(params.page, 'Page'),
            limit: parseOptionalNumberInput(params.limit, 'Issues per Page'),
          }
        }
        const target =
          operation === 'issues_create'
            ? {}
            : { number: parseOptionalNumberInput(params.number, 'Issue Number') }
        if (operation === 'issues_comment') return { ...target, body: params.body }
        if (operation !== 'issues_create' && operation !== 'issues_update') return target
        return {
          ...target,
          title: params.title || undefined,
          description: params.description || undefined,
          status: params.status || undefined,
          priority: params.priority || undefined,
          assigneeId: params.assigneeId || undefined,
          labelIds: parseOptionalJsonInput(params.labelIds, 'Label IDs'),
          dueDate: params.dueDate || undefined,
          parentNumber: parseOptionalNumberInput(params.parentNumber, 'Parent Issue Number'),
        }
      },
    },
  },
  inputs: {
    operation: { type: 'string', description: 'Operation to perform' },
    number: { type: 'number', description: 'Issue number in this workspace' },
    body: { type: 'string', description: 'Comment text' },
    search: { type: 'string', description: 'Title or issue number to find' },
    title: { type: 'string', description: 'Issue title' },
    description: { type: 'string', description: 'Issue description' },
    status: { type: 'string', description: 'Issue status' },
    priority: { type: 'string', description: 'Issue priority' },
    assigneeId: { type: 'string', description: 'Assigned user ID' },
    labelIds: { type: 'json', description: 'Complete list of label IDs' },
    dueDate: { type: 'string', description: 'Due date in YYYY-MM-DD format' },
    parentNumber: { type: 'number', description: 'Parent issue number' },
    labelId: { type: 'string', description: 'Label ID to filter by' },
    page: { type: 'number', description: 'Page number starting at 1' },
    limit: { type: 'number', description: 'Issues per page' },
  },
  outputs: {
    issues: { type: 'array', description: 'Matching issues', items: ISSUE_OUTPUT, condition: LIST },
    hasMore: { type: 'boolean', description: 'Whether another page is available', condition: LIST },
    labels: {
      ...ISSUE_LABELS_OUTPUT,
      condition: { field: 'operation', value: ['issues_list', 'issues_get'] },
    },
    issue: {
      ...ISSUE_OUTPUT,
      condition: { field: 'operation', value: ['issues_get', 'issues_create', 'issues_update'] },
    },
    children: { type: 'array', description: 'Child issues', items: ISSUE_OUTPUT, condition: GET },
    comments: {
      type: 'array',
      description: 'Issue comments',
      items: ISSUE_ENTRY_OUTPUT,
      condition: GET,
    },
    activity: {
      type: 'array',
      description: 'Issue activity',
      items: ISSUE_ENTRY_OUTPUT,
      condition: GET,
    },
    commentsTruncated: {
      type: 'boolean',
      description: 'Whether older comments were omitted',
      condition: GET,
    },
    activityTruncated: {
      type: 'boolean',
      description: 'Whether older activity was omitted',
      condition: GET,
    },
    comment: { ...ISSUE_ENTRY_OUTPUT, description: 'Added comment', condition: COMMENT },
    success: {
      type: 'boolean',
      description: 'Whether the issue was deleted',
      condition: { field: 'operation', value: 'issues_delete' },
    },
  },
}
