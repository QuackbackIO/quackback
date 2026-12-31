/**
 * Audit rows for configuration changes made from the admin app: webhooks,
 * integrations, API keys, stored credentials, email sending and domains.
 *
 * A change is recorded after it commits. Recording never fails the change:
 * every failure on this path is logged and swallowed. Rows carry ids, names
 * and which fields changed, never a secret value (see redact.ts).
 */
import { db, eq, principal, user } from '@/lib/server/db'
import type { PrincipalId } from '@quackback/ids'
import type { AuthContext } from '@/lib/server/functions/auth-helpers'
import { logger } from '@/lib/server/logger'
import {
  actorFromAuth,
  recordAuditEvent,
  type AuditActor,
  type AuditActorType,
  type RecordAuditEventInput,
} from './log'

const log = logger.child({ component: 'audit' })

export type AdminChange = Omit<RecordAuditEventInput, 'actor' | 'headers'>

/** The current request's headers, or none when no request is in scope. */
async function currentRequestHeaders(): Promise<Headers | undefined> {
  try {
    const { getRequestHeaders } = await import('@tanstack/react-start/server')
    return getRequestHeaders()
  } catch {
    return undefined
  }
}

/** Record a change made by the signed-in teammate a server function authorized. */
export async function recordAdminChange(auth: AuthContext, change: AdminChange): Promise<void> {
  try {
    await recordAuditEvent({
      ...change,
      actor: actorFromAuth(auth),
      headers: await currentRequestHeaders(),
    })
  } catch (error) {
    log.error({ err: error, event: change.event }, 'recordAdminChange failed')
  }
}

async function actorFromPrincipalId(principalId: PrincipalId): Promise<AuditActor> {
  const [row] = await db
    .select({
      userId: principal.userId,
      role: principal.role,
      type: principal.type,
      email: user.email,
    })
    .from(principal)
    .leftJoin(user, eq(user.id, principal.userId))
    .where(eq(principal.id, principalId))
    .limit(1)
  if (!row) return {}
  return {
    userId: row.userId,
    email: row.email,
    role: row.role,
    type: row.type as AuditActorType,
  }
}

/**
 * Record a change for a caller that holds only the acting principal's id, such
 * as the return leg of an OAuth flow, where the session was checked earlier.
 */
export async function recordChangeByPrincipal(
  principalId: PrincipalId,
  change: AdminChange
): Promise<void> {
  try {
    await recordAuditEvent({
      ...change,
      actor: await actorFromPrincipalId(principalId),
      headers: await currentRequestHeaders(),
    })
  } catch (error) {
    log.error({ err: error, event: change.event }, 'recordChangeByPrincipal failed')
  }
}
