import { SyncRequestError } from './errors'
import { getIntegration } from '../index'
import { getIntegrationAuth } from '../token-refresh'
import { currentSyncIntegration } from './eligibility'
import { readSyncPayload } from './ledger'
import { syncDestination, syncHash } from './identity'
import type { SyncOperation } from './types'

export async function inspectSyncRemote(op: SyncOperation, reference: string) {
  const integration = await currentSyncIntegration(op)
  const inspect = getIntegration(op.provider)?.issues?.inspect
  if (!integration || !inspect)
    throw new SyncRequestError(
      'SYNC_REMOTE_CHECK_UNAVAILABLE',
      'Remote verification is unavailable for this connection'
    )
  const credentials = await getIntegrationAuth(integration.id)
  if (credentials.installation !== op.installation)
    throw new SyncRequestError(
      'SYNC_CONNECTION_CHANGED',
      'The connection changed. This sync cannot use the new connection.'
    )
  const config = credentials.config
  const payload = readSyncPayload(op)
  const target = payload.data.target ?? { channelId: config.channelId }
  if (
    syncHash(syncDestination(target, config, getIntegration(integration.integrationType))) !==
    op.destinationKey
  )
    throw new SyncRequestError(
      'SYNC_DESTINATION_CHANGED',
      'The destination changed. This sync cannot use the new destination.'
    )
  const auth = {
    ...credentials.config,
    ...credentials.secrets,
    accessToken: credentials.accessToken,
    ...(target as Record<string, unknown>),
  }
  try {
    return await inspect({ auth, reference })
  } catch {
    throw new SyncRequestError(
      'SYNC_REMOTE_CHECK_FAILED',
      'Could not verify that item in the original destination. Check its reference and connection.'
    )
  }
}
