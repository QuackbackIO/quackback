import type { SyncErrorCode, SyncState } from '@/lib/shared/integration-sync'
import type { integrationSyncOperations, Transaction } from '@/lib/server/db'

export type SyncOperation = typeof integrationSyncOperations.$inferSelect
export type SyncExecutor =
  | 'hook'
  | 'refresh'
  | 'ticket-create'
  | 'ticket-comment'
  | 'remote-update'
  | 'post-create'
  | 'inbound-status'
  | 'inbound-assignee'
  | 'inbound-comment'
  | 'relink'
  | 'inbound-webhook'
  | 'label-post'
  | 'customer-fields'
  | 'identify'
  | 'segment'
  | 'archive'
  | 'app-hook'
export interface SyncPayload {
  executor: SyncExecutor
  data: Record<string, unknown>
  reconcileOnly?: boolean
}
export type SyncOutcome =
  | { state: 'succeeded'; result?: Record<string, unknown> }
  | {
      state:
        | 'retry_wait'
        | 'failed'
        | 'auth_required'
        | 'uncertain'
        | 'conflict'
        | 'cancelled'
        | 'superseded'
      errorCode?: SyncErrorCode
      retryAfterMs?: number
      /** Local only. Record a skipped delivery together with its final state. */
      onSuperseded?: (tx: Transaction) => Promise<void>
    }
export interface SyncIntent {
  operationKey: string
  integrationId: string
  installation: string
  provider: string
  direction: 'inbound' | 'outbound'
  kind: string
  sourceType: string
  sourceId: string
  sourceRevision?: string
  destination: Record<string, unknown>
  remoteId?: string
  requestedBy?: string
  payload: SyncPayload
  result?: Record<string, unknown>
  state?: SyncState
  errorCode?: SyncErrorCode
}
export interface SyncClaim {
  operation: SyncOperation
  token: string
}
