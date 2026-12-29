/**
 * Who is in the browser that brings back an OAuth callback.
 *
 * A callback stores someone's account on the workspace, so it must arrive in
 * the browser of the teammate who asked for it. Without this check, a sign-in
 * link sent to somebody else would connect their account to the sender's
 * workspace.
 */
import type { PrincipalId, UserId } from '@quackback/ids'
import { auth } from '@/lib/server/auth'
import { db, principal, eq } from '@/lib/server/db'
import { toSessionScope } from '@/lib/shared/roles'

export type CallbackSessionResult = 'ok' | 'auth_required' | 'session_mismatch'

export async function checkCallbackSession(
  headers: Headers,
  initiatedBy: PrincipalId
): Promise<CallbackSessionResult> {
  try {
    const session = await auth.api.getSession({ headers })
    if (!session?.user) return 'auth_required'
    // Credential-linking is dashboard-only.
    if (toSessionScope(session.session.scope) !== 'dashboard') return 'auth_required'
    const signedIn = await db.query.principal.findFirst({
      where: eq(principal.userId, session.user.id as UserId),
    })
    return signedIn && (signedIn.id as PrincipalId) === initiatedBy ? 'ok' : 'session_mismatch'
  } catch {
    return 'auth_required'
  }
}
