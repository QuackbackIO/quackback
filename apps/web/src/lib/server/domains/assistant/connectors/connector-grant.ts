import { createHash } from 'node:crypto'
import { ForbiddenError } from '@/lib/shared/errors'
import { kvGet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { continuedPermissions, type Initiator } from '../../api-keys/continued-authority'
import { connectorGuard, connectorManagementScopes } from './connector-access'
import type { ConnectorRow } from './connectors.service'

const ttl = 600
const prefix = 'connector:consent:'
interface Pending {
  initiator: Initiator
  binding: string
}
function binding(row: ConnectorRow) {
  return createHash('sha256')
    .update(JSON.stringify([row.id, row.url, row.authMode, row.secrets, row.assignments]))
    .digest('hex')
}

export async function checkInitiator(row: ConnectorRow, initiator: Initiator) {
  const held = await continuedPermissions(initiator, connectorManagementScopes)
  if (!held || row.authMode !== 'oauth')
    throw new ForbiddenError('FORBIDDEN', 'Authorization is unavailable.')
  const guard = connectorGuard(held)
  guard(row.assignments)
  return guard
}

/** Neither the owner nor the key reference is sent to an OAuth provider.
 * The pending state lives in the initiating workspace for ten minutes. */
export async function rememberConsent(row: ConnectorRow, initiator: Initiator, attempt: string) {
  const record: Pending = { initiator, binding: binding(row) }
  if (!(await kvSetNx(prefix + attempt, record, ttl)))
    throw new ForbiddenError('FORBIDDEN', 'Start authorization again.')
}

export async function claimConsent(row: ConnectorRow, attempt: string) {
  const grant = await kvGet<Pending>(prefix + attempt)
  if (
    !grant ||
    grant.binding !== binding(row) ||
    !(await kvSetNx(prefix + 'used:' + attempt, true, ttl))
  ) {
    throw new ForbiddenError('FORBIDDEN', 'Start authorization again.')
  }
  await checkInitiator(row, grant.initiator)
  return grant.initiator
}
