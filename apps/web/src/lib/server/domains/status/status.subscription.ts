/**
 * Status page subscriber pipeline (Status Product Spec §5, §7 decision 1).
 * Subscribers are always principals — no raw-email store, mirroring
 * `changelog-subscription.service.ts`. A visitor without an account becomes a
 * contact principal once they confirm their address
 * (`status.email-subscription.ts`). One page-wide or component-scoped
 * subscription per principal (upsert on conflict), plus any number of
 * single-incident follows (`status_incident_subscriptions`).
 */
import {
  db,
  eq,
  and,
  isNull,
  or,
  sql,
  statusSubscriptions,
  statusIncidentSubscriptions,
  statusIncidents,
  principal,
  user,
  notInArray,
  inArray,
} from '@/lib/server/db'
import { realEmail } from '@/lib/shared/anonymous-email'
import type { PrincipalId, StatusComponentId, StatusIncidentId } from '@quackback/ids'
import { NotFoundError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import type {
  StatusSubscriptionScope,
  StatusSubscriptionSource,
  StatusSubscriptionStatus,
  StatusSubscriptionCsvImportResult,
} from './status.types'

const log = logger.child({ component: 'status-subscriptions' })

/** A transaction handle, or the shared client, for the subscriber writes below. */
type StatusDb = Pick<typeof db, 'select' | 'execute' | 'insert'>

/** Lifecycle states after which an incident or maintenance takes no follows. */
export const ENDED_INCIDENT_STATUSES = ['resolved', 'completed'] as const

/**
 * Who holds a subscriber slot: everyone with an active page or service
 * subscription, and everyone actively following an incident that is still
 * open. A person counts once however many of these they hold. Pass
 * `principalId` to ask about one person.
 */
function slotHoldersSql(principalId?: PrincipalId) {
  const page = db
    .select({ principalId: statusSubscriptions.principalId })
    .from(statusSubscriptions)
    .where(
      and(
        isNull(statusSubscriptions.unsubscribedAt),
        principalId ? eq(statusSubscriptions.principalId, principalId) : undefined
      )
    )
  const follows = db
    .select({ principalId: statusIncidentSubscriptions.principalId })
    .from(statusIncidentSubscriptions)
    .innerJoin(statusIncidents, eq(statusIncidents.id, statusIncidentSubscriptions.incidentId))
    .where(
      and(
        isNull(statusIncidentSubscriptions.unsubscribedAt),
        isNull(statusIncidents.deletedAt),
        notInArray(statusIncidents.status, [...ENDED_INCIDENT_STATUSES]),
        principalId ? eq(statusIncidentSubscriptions.principalId, principalId) : undefined
      )
    )
  return sql`(${page}) UNION (${follows})`
}

/** How many people hold a subscriber slot: what the plan's subscriber cap counts. */
export async function countStatusSubscriberSlots(exec: StatusDb = db): Promise<number> {
  const rows = await exec.execute<{ count: number }>(
    sql`SELECT count(*)::int AS count FROM (${slotHoldersSql()}) AS holders`
  )
  return Number(rows[0]?.count ?? 0)
}

/** Whether this person already holds a slot, so a new subscription of theirs takes none. */
async function holdsSubscriberSlot(exec: StatusDb, principalId: PrincipalId): Promise<boolean> {
  const rows = await exec.execute<{ held: boolean }>(
    sql`SELECT EXISTS (${slotHoldersSql(principalId)}) AS held`
  )
  return rows[0]?.held === true
}

/**
 * The page-wide active-subscriber budget for one transaction. The transaction
 * holds the slot lock, so the count read here is the count every admission in
 * the transaction sees. Only new active subscriptions take a slot.
 */
interface SubscriberSlots {
  limit: number | null
  active: number
}

/** The plan's subscriber cap, read before a transaction opens: the read uses
 *  its own connection, which a transaction holding the only one would wait on. */
export async function subscriberLimit(): Promise<number | null> {
  return (await getTierLimits()).maxStatusSubscribers
}

async function lockSubscriberSlots(exec: StatusDb, limit: number | null): Promise<SubscriberSlots> {
  // No cap means nothing to count, so unlimited plans never serialize on the lock.
  if (limit === null) return { limit, active: 0 }
  await exec.execute(
    sql`SELECT pg_advisory_xact_lock(hashtext('quackback:status_subscriber_slot'))`
  )
  return { limit, active: await countStatusSubscriberSlots(exec) }
}

/** Takes one slot for a new active subscription, or refuses once the plan's cap is full. */
function admitNewSubscriber(slots: SubscriberSlots): void {
  if (slots.limit === null) return
  if (slots.active >= slots.limit) {
    throw new TierLimitError({
      limit: 'maxStatusSubscribers',
      current: slots.active,
      max: slots.limit,
      message: `You've reached your plan's status subscribers limit (${slots.limit}). Upgrade to add more.`,
    })
  }
  slots.active += 1
}

/** Takes a slot for this person unless they already hold one (another
 *  subscription or a follow). No cap: nothing to count or take. */
async function admitUnlessHolding(
  exec: StatusDb,
  slots: SubscriberSlots,
  principalId: PrincipalId
): Promise<void> {
  if (slots.limit === null) return
  if (!(await holdsSubscriberSlot(exec, principalId))) admitNewSubscriber(slots)
}

/** Whether the person has a page or service subscription row at all, and whether it is active. */
async function subscriptionState(
  exec: StatusDb,
  principalId: PrincipalId
): Promise<{ exists: boolean; active: boolean }> {
  const [row] = await exec
    .select({ unsubscribedAt: statusSubscriptions.unsubscribedAt })
    .from(statusSubscriptions)
    .where(eq(statusSubscriptions.principalId, principalId))
    .limit(1)
  return { exists: row !== undefined, active: row !== undefined && row.unsubscribedAt === null }
}

/** A transaction, for the writes a caller enlists in its own. */
export type StatusSubscriptionTx = Parameters<Parameters<typeof db.transaction>[0]>[0]

/** Subscribe (or re-subscribe) a principal. Idempotent: clears a prior
 *  unsubscribe but always applies the new scope/componentIds/source. Only for
 *  the person's own action (self-serve, or an address its owner confirmed);
 *  admin paths use `subscribeUnlessOptedOut`, which never overrides an
 *  opt-out. */
export async function subscribe(
  principalId: PrincipalId,
  scope: StatusSubscriptionScope,
  componentIds: StatusComponentId[],
  source: StatusSubscriptionSource
): Promise<void> {
  log.debug({ principal_id: principalId, scope, source }, 'status subscribe')
  const limit = await subscriberLimit()
  await db.transaction((tx) =>
    writeSubscription(tx, limit, principalId, scope, componentIds, source)
  )
}

/**
 * `subscribe`, inside the caller's transaction. `limit` is the plan's cap,
 * read with `subscriberLimit()` before the transaction opened.
 */
export async function writeSubscription(
  tx: StatusSubscriptionTx,
  limit: number | null,
  principalId: PrincipalId,
  scope: StatusSubscriptionScope,
  componentIds: StatusComponentId[],
  source: StatusSubscriptionSource
): Promise<void> {
  const slots = await lockSubscriberSlots(tx, limit)
  await admitUnlessHolding(tx, slots, principalId)
  await tx
    .insert(statusSubscriptions)
    .values({ principalId, scope, componentIds, source, unsubscribedAt: null })
    .onConflictDoUpdate({
      target: statusSubscriptions.principalId,
      set: { scope, componentIds, unsubscribedAt: null, updatedAt: new Date() },
    })
}

/**
 * Follow one incident's updates, inside the caller's transaction (the
 * person's own action, like `subscribe`): clears a prior unsubscribe of the
 * same follow. Takes a subscriber slot unless the person already holds one.
 * `limit` is the plan's cap, read before the transaction opened.
 */
export async function writeIncidentFollow(
  tx: StatusSubscriptionTx,
  limit: number | null,
  principalId: PrincipalId,
  incidentId: StatusIncidentId,
  source: StatusSubscriptionSource
): Promise<void> {
  log.debug({ principal_id: principalId, incident_id: incidentId, source }, 'status follow')
  const slots = await lockSubscriberSlots(tx, limit)
  await admitUnlessHolding(tx, slots, principalId)
  await tx
    .insert(statusIncidentSubscriptions)
    .values({ principalId, incidentId, source, unsubscribedAt: null })
    .onConflictDoUpdate({
      target: [statusIncidentSubscriptions.principalId, statusIncidentSubscriptions.incidentId],
      set: { unsubscribedAt: null, updatedAt: new Date() },
    })
}

/** Admin-side subscribe (manual add, CSV import), page-wide. Someone who
 *  unsubscribed stays unsubscribed: the conflict update only applies to an
 *  active row, so an opted-out row returns nothing. Returns whether the
 *  person is now subscribed. A brand-new row takes a slot; an existing
 *  active or opted-out row does not. */
async function subscribeUnlessOptedOut(
  exec: StatusDb,
  principalId: PrincipalId,
  source: StatusSubscriptionSource,
  slots: SubscriberSlots
): Promise<boolean> {
  const state = await subscriptionState(exec, principalId)
  if (!state.exists) await admitUnlessHolding(exec, slots, principalId)
  const rows = await exec
    .insert(statusSubscriptions)
    .values({ principalId, scope: 'page', componentIds: [], source, unsubscribedAt: null })
    .onConflictDoUpdate({
      target: statusSubscriptions.principalId,
      set: { scope: 'page', componentIds: [] },
      setWhere: isNull(statusSubscriptions.unsubscribedAt),
    })
    .returning({ id: statusSubscriptions.id })
  return rows.length > 0
}

/** Soft opt-out from every status email: the page or service subscription
 *  and every incident follow. Keeps the rows (and their `source` provenance)
 *  for audit. An address can be held by both an account and a contact (an
 *  email subscriber who later signed up), and an unsubscribe link speaks for
 *  the address, so every principal holding it is opted out. */
export async function unsubscribe(principalId: PrincipalId): Promise<void> {
  log.debug({ principal_id: principalId }, 'status unsubscribe')
  const now = new Date()
  await db.transaction(async (tx) => {
    const holders = await principalsSharingAddress(tx, principalId)
    await tx
      .update(statusSubscriptions)
      .set({ unsubscribedAt: now, updatedAt: now })
      .where(
        and(
          inArray(statusSubscriptions.principalId, holders),
          isNull(statusSubscriptions.unsubscribedAt)
        )
      )
    await tx
      .update(statusIncidentSubscriptions)
      .set({ unsubscribedAt: now, updatedAt: now })
      .where(
        and(
          inArray(statusIncidentSubscriptions.principalId, holders),
          isNull(statusIncidentSubscriptions.unsubscribedAt)
        )
      )
  })
}

/** This principal, plus the account or contacts reached at the same address. */
async function principalsSharingAddress(
  tx: StatusSubscriptionTx,
  principalId: PrincipalId
): Promise<PrincipalId[]> {
  const [self] = await tx
    .select({ email: user.email, contactEmail: principal.contactEmail })
    .from(principal)
    .leftJoin(user, eq(principal.userId, user.id))
    .where(eq(principal.id, principalId))
    .limit(1)
  const address = (realEmail(self?.email) ?? self?.contactEmail)?.toLowerCase()
  if (!address) return [principalId]
  const others = await tx
    .select({ id: principal.id })
    .from(principal)
    .leftJoin(user, eq(principal.userId, user.id))
    .where(
      or(
        sql`lower(${user.email}) = ${address}`,
        and(isNull(principal.userId), sql`lower(${principal.contactEmail}) = ${address}`)
      )
    )
  return [...new Set([principalId, ...others.map((o) => o.id)])]
}

/** Clears a prior unsubscribe and updates scope/componentIds; a no-op create
 *  when no row exists yet (falls through to the same upsert as `subscribe`). */
export async function resubscribe(
  principalId: PrincipalId,
  scope: StatusSubscriptionScope,
  componentIds: StatusComponentId[],
  source: StatusSubscriptionSource = 'self_serve'
): Promise<void> {
  await subscribe(principalId, scope, componentIds, source)
}

export async function getMySubscription(
  principalId: PrincipalId
): Promise<StatusSubscriptionStatus> {
  const row = await db.query.statusSubscriptions.findFirst({
    where: eq(statusSubscriptions.principalId, principalId),
  })
  if (!row) {
    return {
      principalId,
      subscribed: false,
      scope: 'page',
      componentIds: [],
      source: null,
      unsubscribedAt: null,
    }
  }
  return {
    principalId,
    subscribed: row.unsubscribedAt === null,
    scope: row.scope,
    componentIds: row.componentIds as StatusComponentId[],
    source: row.source,
    unsubscribedAt: row.unsubscribedAt,
  }
}

/** Admin "add a subscriber" by a single email. Matches an EXISTING account
 *  (case-insensitive) and subscribes the principal page-wide; never creates a
 *  portal account. 404s a clear message when no account matches the email.
 *  Someone who unsubscribed is skipped, not re-subscribed: returns
 *  `{ subscribed: false }`. */
export async function addStatusSubscriberByEmail(email: string): Promise<{ subscribed: boolean }> {
  const normalized = email.trim().toLowerCase()
  const matched = await db
    .select({ principalId: principal.id })
    .from(user)
    .innerJoin(principal, eq(principal.userId, user.id))
    .where(sql`lower(${user.email}) = ${normalized}`)
    .limit(1)

  const row = matched[0]
  if (!row) {
    throw new NotFoundError('STATUS_SUBSCRIBER_NOT_FOUND', 'No matching user for that email')
  }

  const limit = await subscriberLimit()

  return db.transaction(async (tx) => {
    const slots = await lockSubscriberSlots(tx, limit)
    return { subscribed: await subscribeUnlessOptedOut(tx, row.principalId, 'admin', slots) }
  })
}

/**
 * Admin CSV bulk import of subscriber emails. Mirrors
 * `importChangelogSubscribersFromEmails`: normalize + dedupe, match EXISTING
 * accounts by lower(email), skip (never create) unmatched, and upsert each
 * match page-wide with the `csv_import` source. A matched person who
 * unsubscribed is skipped too: an import never overrides an opt-out. Returns
 * the tallies so the UI can say what was skipped and why.
 */
export async function importStatusSubscribersFromEmails(
  emails: string[]
): Promise<StatusSubscriptionCsvImportResult> {
  const normalized = [...new Set(emails.map((e) => e.trim().toLowerCase()).filter(Boolean))]
  if (normalized.length === 0) {
    return { imported: 0, skipped: 0, optedOut: 0, total: 0 }
  }

  // One transaction: a file that would take the workspace past its plan cap is
  // refused whole, so an admin never sees a partial import.
  const limit = await subscriberLimit()
  return db.transaction(async (tx) => {
    const slots = await lockSubscriberSlots(tx, limit)
    let imported = 0
    let optedOut = 0
    for (const email of normalized) {
      const matched = await tx
        .select({ principalId: principal.id })
        .from(user)
        .innerJoin(principal, eq(principal.userId, user.id))
        .where(sql`lower(${user.email}) = ${email}`)
        .limit(1)

      const row = matched[0]
      if (!row) continue

      if (await subscribeUnlessOptedOut(tx, row.principalId, 'csv_import', slots)) imported++
      else optedOut++
    }

    return {
      imported,
      skipped: normalized.length - imported - optedOut,
      optedOut,
      total: normalized.length,
    }
  })
}

/** Admin "remove" on one subscriber from the list. Sets the same opt-out
 *  `unsubscribe` sets (their page or service subscription and every incident
 *  follow) and keeps the rows, so the person's history and their own
 *  re-subscribe path are unchanged. Someone already opted out is left alone
 *  (their original opt-out time stays), and reports `{ removed: false }`. */
export async function removeStatusSubscriberByAdmin(
  principalId: PrincipalId
): Promise<{ removed: boolean }> {
  const state = await subscriptionState(db, principalId)
  const [follow] = await db
    .select({ id: statusIncidentSubscriptions.id })
    .from(statusIncidentSubscriptions)
    .where(
      and(
        eq(statusIncidentSubscriptions.principalId, principalId),
        isNull(statusIncidentSubscriptions.unsubscribedAt)
      )
    )
    .limit(1)
  if (!state.active && !follow) return { removed: false }
  await unsubscribe(principalId)
  log.info({ principal_id: principalId }, 'status subscriber removed by admin')
  return { removed: true }
}

export {
  countActiveSubscribersForComponents,
  getActiveSubscribersForComponents,
  getActiveSubscriptionsForComponents,
  type ActiveStatusSubscription,
} from './status.subscription-reach'
