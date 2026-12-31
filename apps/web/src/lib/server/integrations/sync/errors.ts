import { ValidationError, ServiceUnavailableError } from '@/lib/shared/errors'

/** Why the sync history refused a request; the page words each in the teammate's language. */
export type SyncRefusalCode =
  | 'SYNC_ITEM_UNAVAILABLE'
  | 'SYNC_NOT_PERMITTED'
  | 'SYNC_ACTION_UNAVAILABLE'
  | 'SYNC_CONNECTION_UNAVAILABLE'
  | 'SYNC_REMOTE_UNCONFIRMED'
  | 'SYNC_INVALID_REQUEST'
  | 'SYNC_CHANGED'
  | 'SYNC_ORIGINAL_DATA_UNAVAILABLE'
  | 'SYNC_REMOTE_CHECK_UNAVAILABLE'
  | 'SYNC_CONNECTION_CHANGED'
  | 'SYNC_DESTINATION_CHANGED'
  | 'SYNC_REMOTE_CHECK_FAILED'

/** Messages in this class are authored for people, never copied from provider/SQL errors. */
export class SyncRequestError extends Error {
  constructor(
    readonly code: SyncRefusalCode,
    message: string
  ) {
    super(message)
  }
}

export async function publicSyncResult<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof SyncRequestError) throw new ValidationError(error.code, error.message)
    throw new ServiceUnavailableError(
      'SYNC_REQUEST_FAILED',
      'Could not complete this sync request. Refresh and try again.',
      error
    )
  }
}
