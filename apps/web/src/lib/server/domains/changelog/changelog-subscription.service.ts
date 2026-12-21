/**
 * Changelog subscriber pipeline (Changelog Settings §2, opt-out model).
 *
 * `changelog_subscriptions` is the dedicated subscriber source, additive to
 * the legacy linked-post subscribers (see `getChangelogSubscriberTargets` in
 * events/targets.ts, which unions both). This module owns every write to
 * that table: lazy auto-subscribe at the principal-touch seams, self-serve
 * subscribe/unsubscribe, admin CSV import, and status lookups for the
 * People-directory per-user toggle.
 */
import { db, eq, and, inArray, isNull, changelogSubscriptions } from '@/lib/server/db'
import {
  matchSubscribers,
  normalizedAddresses,
  subscriberCounts,
} from '@/lib/server/subscriber-import'
import type { PrincipalId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { getChangelogSettings } from '@/lib/server/domains/settings/settings.changelog'
import type {
  ChangelogSubscriptionSource,
  ChangelogSubscriptionStatus,
  ChangelogCsvImportResult,
} from './changelog-subscription.types'

const log = logger.child({ component: 'changelog-subscriptions' })

/**
 * Subscribe (or re-subscribe) a principal. Idempotent: a re-subscribe after
 * a prior unsubscribe clears `unsubscribedAt` but keeps the original
 * `source` (the provenance of how they first joined).
 */
async function upsertSubscription(
  principalId: PrincipalId,
  source: ChangelogSubscriptionSource
): Promise<void> {
  await db
    .insert(changelogSubscriptions)
    .values({ principalId, source })
    .onConflictDoUpdate({
      target: changelogSubscriptions.principalId,
      set: { unsubscribedAt: null },
    })
}

/**
 * Lazy auto-subscribe, called from the principal-touch seams (widget
 * identify, first portal account creation, conversation contact capture)
 * when `changelog.autoSubscribe` is on. A no-op once a row exists — even a
 * previously-unsubscribed principal is NOT re-subscribed by this path (only
 * an explicit self-serve/admin action clears an unsubscribe); it only fills
 * in principals with no subscription row at all.
 */
export async function ensureAutoSubscribed(principalId: PrincipalId): Promise<void> {
  const { autoSubscribe } = await getChangelogSettings()
  if (!autoSubscribe) return

  await db
    .insert(changelogSubscriptions)
    .values({ principalId, source: 'auto' })
    .onConflictDoNothing({ target: changelogSubscriptions.principalId })
}

/** Self-serve Subscribe button on the public changelog page. */
export async function subscribeSelfServe(principalId: PrincipalId): Promise<void> {
  log.debug({ principal_id: principalId }, 'self-serve changelog subscribe')
  await upsertSubscription(principalId, 'self_serve')
}

/** Admin manually subscribing a person from the People directory. */
export async function subscribeAdmin(principalId: PrincipalId): Promise<void> {
  log.debug({ principal_id: principalId }, 'admin changelog subscribe')
  await upsertSubscription(principalId, 'admin')
}

/**
 * Soft opt-out — keeps the row (and its `source` provenance) for audit.
 *
 * Creates the row when there is none: someone who hears about releases only
 * through a linked post they follow has no subscription row, and the opt-out
 * row is what excludes them from that source too. A row created here records
 * the person's own action, so its source is `self_serve`.
 */
export async function unsubscribeChangelog(principalId: PrincipalId): Promise<void> {
  log.debug({ principal_id: principalId }, 'changelog unsubscribe')
  const unsubscribedAt = new Date()
  await db
    .insert(changelogSubscriptions)
    .values({ principalId, source: 'self_serve', unsubscribedAt })
    .onConflictDoUpdate({
      target: changelogSubscriptions.principalId,
      set: { unsubscribedAt },
    })
}

export async function getChangelogSubscriptionStatus(
  principalId: PrincipalId
): Promise<ChangelogSubscriptionStatus> {
  const row = await db.query.changelogSubscriptions.findFirst({
    where: eq(changelogSubscriptions.principalId, principalId),
  })
  if (!row) {
    return { principalId, subscribed: false, source: null, unsubscribedAt: null }
  }
  return {
    principalId,
    subscribed: row.unsubscribedAt === null,
    source: row.source,
    unsubscribedAt: row.unsubscribedAt,
  }
}

/**
 * Admin CSV import of subscriber emails (Email header column). Only matches
 * EXISTING accounts by email — this pipeline subscribes people, it never
 * creates portal accounts from a spreadsheet. Case-insensitive match,
 * de-duplicated. Requires explicit admin consent (enforced at the caller —
 * the settings UI shows the consent-warning copy before this runs).
 */
export async function importChangelogSubscribersFromEmails(
  emails: string[]
): Promise<ChangelogCsvImportResult> {
  const normalized = normalizedAddresses(emails)
  if (normalized.length === 0) return subscriberCounts(0, 0, 0)
  return db.transaction(async (tx) => {
    const { matched, eligible } = await matchSubscribers(tx, normalized, 'changelog')
    if (!matched.length) return subscriberCounts(normalized.length, 0, 0)
    // Never reset an unsubscribe or change an existing subscription source.
    if (eligible.length) {
      await tx
        .insert(changelogSubscriptions)
        .values(eligible.map(({ principalId }) => ({ principalId, source: 'csv_import' as const })))
        .onConflictDoNothing({ target: changelogSubscriptions.principalId })
    }
    const active = await tx
      .select({ id: changelogSubscriptions.id })
      .from(changelogSubscriptions)
      .where(
        and(
          inArray(
            changelogSubscriptions.principalId,
            matched.map((row) => row.principalId)
          ),
          isNull(changelogSubscriptions.unsubscribedAt)
        )
      )
    return subscriberCounts(normalized.length, matched.length, active.length)
  })
}
