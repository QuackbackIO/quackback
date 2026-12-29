import { ForbiddenError } from '@/lib/shared/errors'
import { kvGet, kvSetNx } from '@/lib/server/kv/pg-kv'
import { continuedPermissions, type Initiator } from '../../api-keys/continued-authority'
import { connectorGuard, connectorManagementScopes } from './connector-access'
import { readSecrets } from './connector-secrets'
import type { ConnectorRow } from './connectors.service'

/** Why a returning sign-in was not accepted. The settings page puts it in words. */
export type SignInRefusal = 'state_expired' | 'auth_required' | 'session_mismatch'
export class ConnectorSignInRefusedError extends ForbiddenError {
  constructor(public readonly reason: SignInRefusal) {
    super('FORBIDDEN', 'Start authorization again.')
    this.name = 'ConnectorSignInRefusedError'
  }
}

const ttl = 600
const prefix = 'connector:consent:'
interface Pending {
  initiator: Initiator
  binding: string
}
/**
 * What the person agreed to. A later attempt retires this one. The tokens in
 * use are left out: refreshing them while the person is signing in changes
 * nothing about their consent.
 */
function binding(row: ConnectorRow) {
  const attempt = readSecrets(row).oauth?.signIn?.attempt ?? null
  return JSON.stringify([row.id, row.url, row.authMode, row.assignments, attempt])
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

/**
 * Redeem a consent once, in the browser of the person who started it. That
 * holds for a sign-in started with a personal key too: its owner opens the link.
 * The session is checked first, so signing in and returning still works.
 */
export async function claimConsent(row: ConnectorRow, attempt: string, headers: Headers) {
  const grant = await kvGet<Pending>(prefix + attempt)
  if (!grant || grant.binding !== binding(row))
    throw new ConnectorSignInRefusedError('state_expired')
  const { checkCallbackSession } = await import('@/lib/server/auth/callback-session')
  const session = await checkCallbackSession(headers, grant.initiator.principalId)
  if (session !== 'ok') throw new ConnectorSignInRefusedError(session)
  if (!(await kvSetNx(prefix + 'used:' + attempt, true, ttl)))
    throw new ConnectorSignInRefusedError('state_expired')
  await checkInitiator(row, grant.initiator)
  return grant.initiator
}
