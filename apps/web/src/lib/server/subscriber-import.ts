import {
  eq,
  inArray,
  principal,
  sql,
  user,
  type Transaction,
  and,
  isNull,
  isNotNull,
  changelogSubscriptions,
  statusSubscriptions,
} from '@/lib/server/db'
import { realEmail } from '@/lib/shared/anonymous-email'
import type { PrincipalId } from '@quackback/ids'

export function normalizedAddresses(emails: readonly string[]) {
  return [...new Set(emails.map((email) => email.trim().toLowerCase()).filter(Boolean))]
}

/** Match a whole batch using one account lookup. Never subscribe a service,
 * a placeholder address, or a case-insensitive address with two owners. */
export async function matchSubscribers(
  tx: Transaction,
  emails: string[],
  channel: 'status' | 'changelog'
) {
  const email = sql<string>`lower(${user.email})`
  const rows = await tx
    .select({ principalId: principal.id, email, kind: principal.type })
    .from(user)
    .innerJoin(principal, eq(principal.userId, user.id))
    .where(inArray(email, emails))
    .orderBy(principal.id)
  const unique = new Map<string, PrincipalId | null>()
  for (const row of rows) {
    if (row.kind === 'service' || !realEmail(row.email)) continue
    unique.set(row.email, unique.has(row.email) ? null : row.principalId)
  }
  const matched = [...unique].flatMap(([email, principalId]) =>
    principalId ? [{ email, principalId }] : []
  )
  if (!matched.length) return { matched, eligible: matched }
  // A contact may unsubscribe before creating an account. A file import
  // must respect that choice for the same channel only.
  const subscriptions = channel === 'status' ? statusSubscriptions : changelogSubscriptions
  const contact = sql<string>`lower(${principal.contactEmail})`
  const blocked = await tx
    .select({ email: contact })
    .from(principal)
    .innerJoin(subscriptions, eq(subscriptions.principalId, principal.id))
    .where(
      and(
        isNull(principal.userId),
        isNotNull(subscriptions.unsubscribedAt),
        inArray(contact, emails)
      )
    )
  const optedOut = new Set(blocked.map((row) => row.email))
  const eligible = matched.filter((row) => !optedOut.has(row.email))
  return { matched, eligible }
}

export function subscriberCounts(total: number, matched: number, imported: number) {
  return { total, imported, skipped: total - matched, optedOut: matched - imported }
}
