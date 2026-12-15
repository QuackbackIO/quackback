/**
 * Sync history words built from data: a sync's state, its kind, an attempt's
 * outcome, the filters and the recovery actions, in the teammate's language.
 * The shared `SYNC_LABELS` keep the English the API reports.
 */
import { defineMessages, type IntlShape, type MessageDescriptor } from 'react-intl'
import type { SyncAction, SyncFilter, SyncState } from '@/lib/shared/integration-sync'

const STATE: Record<SyncState, MessageDescriptor> = defineMessages({
  queued: { id: 'admin.settings.integrations.sync.state.queued', defaultMessage: 'Queued' },
  running: { id: 'admin.settings.integrations.sync.state.running', defaultMessage: 'Syncing' },
  retry_wait: {
    id: 'admin.settings.integrations.sync.state.retryWait',
    defaultMessage: 'Retry scheduled',
  },
  failed: { id: 'admin.settings.integrations.sync.state.failed', defaultMessage: 'Failed' },
  auth_required: {
    id: 'admin.settings.integrations.sync.state.authRequired',
    defaultMessage: 'Authentication required',
  },
  uncertain: {
    id: 'admin.settings.integrations.sync.state.uncertain',
    defaultMessage: 'Outcome unknown',
  },
  conflict: {
    id: 'admin.settings.integrations.sync.state.conflict',
    defaultMessage: 'Needs review',
  },
  succeeded: {
    id: 'admin.settings.integrations.sync.state.succeeded',
    defaultMessage: 'Successful',
  },
  cancelled: {
    id: 'admin.settings.integrations.sync.state.cancelled',
    defaultMessage: 'Cancelled',
  },
  superseded: {
    id: 'admin.settings.integrations.sync.state.superseded',
    defaultMessage: 'Superseded',
  },
})

const ATTEMPT: Record<string, MessageDescriptor> = defineMessages({
  remote_succeeded: {
    id: 'admin.settings.integrations.sync.attempt.remoteSucceeded',
    defaultMessage: 'Remote change confirmed',
  },
  manually_verified: {
    id: 'admin.settings.integrations.sync.attempt.manuallyVerified',
    defaultMessage: 'Manually linked',
  },
  late_result: {
    id: 'admin.settings.integrations.sync.attempt.lateResult',
    defaultMessage: 'Late result received',
  },
  interrupted: {
    id: 'admin.settings.integrations.sync.attempt.interrupted',
    defaultMessage: 'Interrupted',
  },
  recorded: { id: 'admin.settings.integrations.sync.attempt.recorded', defaultMessage: 'Recorded' },
})

const KIND: Record<string, MessageDescriptor> = defineMessages({
  create: { id: 'admin.settings.integrations.sync.kind.create', defaultMessage: 'Create item' },
  refresh: {
    id: 'admin.settings.integrations.sync.kind.refresh',
    defaultMessage: 'Update content',
  },
  status: { id: 'admin.settings.integrations.sync.kind.status', defaultMessage: 'Update status' },
  'label-post': {
    id: 'admin.settings.integrations.label.summary',
    defaultMessage: 'Posts from label',
  },
  'receive-status': {
    id: 'admin.settings.integrations.sync.kind.receiveStatus',
    defaultMessage: 'Status received',
  },
  'receive-webhook': {
    id: 'admin.settings.integrations.sync.kind.receiveWebhook',
    defaultMessage: 'Webhook received',
  },
  membership: {
    id: 'admin.settings.integrations.sync.kind.membership',
    defaultMessage: 'Segment membership',
  },
  'customer-fields': {
    id: 'admin.settings.integrations.customerFields.title',
    defaultMessage: 'Customer fields',
  },
  identify: { id: 'admin.settings.integrations.sync.kind.identify', defaultMessage: 'Update user' },
  archive: { id: 'admin.settings.integrations.sync.kind.archive', defaultMessage: 'Archive item' },
  'app-hook': { id: 'admin.settings.integrations.sync.kind.appHook', defaultMessage: 'App event' },
  notify: { id: 'admin.settings.integrations.sync.kind.notify', defaultMessage: 'Notification' },
  link: { id: 'admin.settings.integrations.sync.kind.link', defaultMessage: 'Link existing item' },
  assignee: {
    id: 'admin.settings.integrations.sync.kind.assignee',
    defaultMessage: 'Update assignee',
  },
  comment: {
    id: 'admin.settings.integrations.sync.kind.comment',
    defaultMessage: 'Post reply as comment',
  },
  'comment-update': {
    id: 'admin.settings.integrations.sync.kind.commentUpdate',
    defaultMessage: 'Update comment',
  },
  'comment-delete': {
    id: 'admin.settings.integrations.sync.kind.commentDelete',
    defaultMessage: 'Delete comment',
  },
  'comment-import': {
    id: 'admin.settings.integrations.sync.kind.commentImport',
    defaultMessage: 'Bring comment in',
  },
  'comment-import-update': {
    id: 'admin.settings.integrations.sync.kind.commentImportUpdate',
    defaultMessage: 'Update brought-in comment',
  },
  'comment-import-delete': {
    id: 'admin.settings.integrations.sync.kind.commentImportDelete',
    defaultMessage: 'Remove brought-in comment',
  },
  relink: { id: 'admin.settings.integrations.sync.kind.relink', defaultMessage: 'Link found item' },
  'issue-status': {
    id: 'admin.settings.integrations.sync.kind.issueStatus',
    defaultMessage: 'Update issue status',
  },
  'issue-priority': {
    id: 'admin.settings.integrations.sync.kind.issuePriority',
    defaultMessage: 'Update issue priority',
  },
  'issue-assignees': {
    id: 'admin.settings.integrations.sync.kind.issueAssignees',
    defaultMessage: 'Update issue assignees',
  },
  'issue-title': {
    id: 'admin.settings.integrations.sync.kind.issueTitle',
    defaultMessage: 'Update issue title',
  },
  other: { id: 'admin.settings.integrations.sync.kind.other', defaultMessage: 'Sync activity' },
})

export const FILTERS: Array<[SyncFilter, MessageDescriptor]> = [
  ['all', { id: 'admin.settings.integrations.sync.filter.all', defaultMessage: 'All' }],
  [
    'attention',
    { id: 'admin.settings.integrations.sync.filter.attention', defaultMessage: 'Needs attention' },
  ],
  [
    'progress',
    { id: 'admin.settings.integrations.sync.filter.progress', defaultMessage: 'In progress' },
  ],
  [
    'successful',
    { id: 'admin.settings.integrations.sync.filter.successful', defaultMessage: 'Successful' },
  ],
]

export const ACTIONS: Record<SyncAction, MessageDescriptor> = defineMessages({
  retry: { id: 'admin.settings.integrations.sync.action.retry', defaultMessage: 'Try again' },
  cancel: { id: 'admin.settings.integrations.sync.action.cancel', defaultMessage: 'Cancel' },
  reconcile: {
    id: 'admin.settings.integrations.sync.action.reconcile',
    defaultMessage: 'Check result',
  },
  keep_remote: {
    id: 'admin.settings.integrations.sync.action.keepRemote',
    defaultMessage: 'Dismiss change',
  },
  link_existing: {
    id: 'admin.settings.integrations.sync.action.linkExisting',
    defaultMessage: 'Link existing item',
  },
})

export function syncStateWord(intl: IntlShape, state: SyncState): string {
  return intl.formatMessage(STATE[state])
}

export function syncKindWord(intl: IntlShape, kind: string): string {
  return intl.formatMessage(KIND[kind] ?? KIND.other)
}

/** An attempt's outcome: a sync state, one of the attempt outcomes, or "Recorded". */
export function attemptWord(intl: IntlShape, state: string): string {
  if (state in STATE) return intl.formatMessage(STATE[state as SyncState])
  return intl.formatMessage(ATTEMPT[state] ?? ATTEMPT.recorded)
}
