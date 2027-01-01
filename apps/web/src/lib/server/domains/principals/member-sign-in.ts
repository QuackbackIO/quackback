import { db, lt, max, principal, session, sql } from '@/lib/server/db'

/** Left join lastSession by user id so members with no sessions are included. */
export function memberSignIn(activeBefore: Date | null = null, includeSso = true) {
  const lastSession = db
    .select({ userId: session.userId, lastSignInAt: max(session.createdAt).as('last_sign_in_at') })
    .from(session)
    .where(activeBefore ? lt(session.createdAt, activeBefore) : undefined)
    .groupBy(session.userId)
    .as('last_session')
  // SSO activity can outlive its session. Apply the same strict grace cutoff
  // to both sources before choosing the more recent timestamp.
  const lastSso = activeBefore
    ? sql`case when ${lt(principal.lastSsoSignInAt, activeBefore)} then ${principal.lastSsoSignInAt} end`
    : principal.lastSsoSignInAt
  return {
    lastSession,
    lastSignInAt: includeSso
      ? sql<Date | string | null>`greatest(${lastSession.lastSignInAt}, ${lastSso})`
      : lastSession.lastSignInAt,
  }
}
