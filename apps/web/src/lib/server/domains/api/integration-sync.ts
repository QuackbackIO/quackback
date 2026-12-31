import { encrypt, decrypt } from '@/lib/server/encryption'
import { z } from 'zod'
import { ValidationError } from '@/lib/shared/errors'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { SyncHistoryItem } from '@/lib/shared/integration-sync'
import * as history from '@/lib/server/integrations/sync/history'
import { publicSyncResult } from '@/lib/server/integrations/sync/errors'
import { apiScopeHeld, type ApiAuthContext } from './auth'
import { validatedQuery } from './query'
import { serviceActorFromApiAuth } from './service-actor'
import {
  syncId,
  syncPage,
  type syncRecovery,
  type syncReference,
} from './integration-sync-contract'

const purpose = 'integration-history-cursor'
const pageToken = z.strictObject({
  at: z.iso.datetime(),
  id: syncId,
  provider: z.string(),
  filter: z.string(),
})
function resume(token: string | undefined, provider: string, filter: string) {
  if (!token) return
  try {
    const cursor = pageToken.parse(JSON.parse(decrypt(token, purpose)))
    if (cursor.provider === provider && cursor.filter === filter)
      return { at: cursor.at, id: cursor.id }
  } catch {
    /* Fail closed for malformed and mismatched cursors. */
  }
  throw new ValidationError(
    'INVALID_CURSOR',
    'Request the next page using the same provider and filter.'
  )
}
function id(input: string) {
  if (!syncId.safeParse(input).success)
    throw new ValidationError('INVALID_ID', 'Supply a sync operation UUID.')
  return input
}

// Third-party links can have signed query parameters or secret paths. Do
// not expose them in list output or copy the provider's error or payload.
function summary(auth: ApiAuthContext, item: SyncHistoryItem) {
  const { remoteUrl: _remoteUrl, version, ...rest } = item
  const manage =
    auth.permissions.has(PERMISSIONS.INTEGRATION_MANAGE) &&
    apiScopeHeld(auth, 'write:access') &&
    apiScopeHeld(auth, 'write:settings') &&
    apiScopeHeld(auth, 'write:feedback')
  return { ...rest, revision: version, actions: manage ? item.actions : [] }
}
export async function listOperations(auth: ApiAuthContext, url: URL) {
  const { provider, filter, cursor } = validatedQuery(url, syncPage)
  const request = { provider, filter, cursor: resume(cursor, provider, filter) }
  const page = await publicSyncResult(() =>
    history.listSyncHistory(request, serviceActorFromApiAuth(auth))
  )
  if (!page.available)
    throw new ValidationError(
      'SYNC_UNAVAILABLE',
      'No active sync history. Check the provider and its destination.'
    )
  const next = page.nextCursor
    ? encrypt(JSON.stringify({ ...page.nextCursor, provider, filter }), purpose)
    : null
  return {
    data: page.items.filter((item) => item.sourceTitle !== null).map((item) => summary(auth, item)),
    pagination: { hasMore: next !== null, cursor: next },
  }
}
export async function inspectOperation(auth: ApiAuthContext, input: string) {
  const operationId = id(input)
  const { item, remote, attempts, preview } = await publicSyncResult(() =>
    history.inspectSyncOperation(operationId, serviceActorFromApiAuth(auth))
  )
  return {
    item: summary(auth, item),
    preview,
    remote: remote && { title: remote.title, content: remote.content },
    attempts: attempts.map(({ errorCode: _code, ...attempt }) => attempt),
  }
}
export async function verifyReference(
  auth: ApiAuthContext,
  input: string,
  { reference }: z.infer<typeof syncReference>
) {
  const operationId = id(input)
  const { externalUrl: _url, ...data } = await publicSyncResult(() =>
    history.verifySyncReference(operationId, reference, serviceActorFromApiAuth(auth))
  )
  return data
}
export function recoverOperation(
  auth: ApiAuthContext,
  input: string,
  { revision, ...fields }: z.infer<typeof syncRecovery>
) {
  const operationId = id(input)
  return publicSyncResult(() =>
    history.actOnSync(
      { id: operationId, version: revision, ...fields },
      serviceActorFromApiAuth(auth)
    )
  )
}
