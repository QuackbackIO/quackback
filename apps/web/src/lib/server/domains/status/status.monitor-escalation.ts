/**
 * The escalation sweep's work: post monitor incidents nobody acted on, with
 * no person, through the unattended post guard (status.monitor-guard.ts).
 * Confirm first posts at `post_at`; Post automatically and a reopen are due
 * at confirmation. A post the guard holds back is not posted, the team is
 * told "Could not verify, not posted" (once per reason), and the sweep tries
 * again the next minute.
 *
 * After `FLAP_AUTO_POSTS` unattended posts in `FLAP_WINDOW_MS`, a monitor on
 * Post automatically switches to Confirm first and the team is told. Emails
 * from unattended posts are capped per workspace per day
 * (`autoPostEmailsPerDay`); past the cap they post without the email.
 *
 * Lock order as for every monitor path: `status_monitor_state`, then the
 * downtime row, then the incident row, then services. No call here touches
 * the global `db` inside a transaction.
 */
import type { StatusGroupDraftId, StatusMonitorDowntimeId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  exists,
  gt,
  isNotNull,
  isNull,
  lte,
  notInArray,
  or,
  sql,
  statusComponents,
  statusGroupDrafts,
  statusMonitorDowntimes,
  type StatusPostBlockedReason,
  type Transaction,
} from '@/lib/server/db'
import { emit } from '@/lib/server/events/emit'
import { statusMonitorAutoPosted, statusMonitorPostBlocked } from '@/lib/server/events/catalogue'
import { logger } from '@/lib/server/logger'
import { componentReadFilter } from '@/lib/server/policy/status'
import { retryOnDeadlock } from '@/lib/server/utils'
import {
  EMAIL_CAP_WINDOW_MS,
  countAutoPosts,
  dampFlapping,
  guardMonitor,
  readEmailCap,
  type AutoPostOutcome,
  type EscalationDeps,
} from './status.monitor-autopost'
import {
  LASTING_BLOCK_REASONS,
  checkPostPreconditions,
  evaluatePostGuard,
  type PostGuardFacts,
} from './status.monitor-guard'
import { heartbeatFreshCheck, ingestCoversDown } from './status.heartbeat'
import { inboundFreshCheck, inboundStaleMs } from './status.inbound-alert'
import {
  readIngestAliveSince,
  readSourceAvailability,
  runFreshCheck,
} from './status.monitor-guard-facts'
import { lockMonitorState } from './status.monitor'
import { initialPostAt } from './status.monitor-timing'
import { autoPostGroupDraft, postGroupDraftUnattended } from './status.monitor-group-escalation'
import { publishDowntime } from './status.monitor-post'
import {
  lockDowntime,
  readMonitor,
  type ComponentRow,
  type DowntimeRow,
} from './status.monitor-locks'
import { HEARTBEAT_SOURCE_ID, pushSourceOf } from './status.monitor-sources'

const log = logger.child({ component: 'status-escalation' })

/** At most this many due rows per sweep tick; the rest wait for the next. */
const SWEEP_BATCH = 50
/**
 * Due rows worked on at once. Each may wait on the prober's fresh check for
 * up to `freshCheckWaitMs`, so an outage that takes several monitors down together is posted
 * in a few rounds, not one after another.
 */
const SWEEP_CONCURRENCY = 5

/** Open Not posted downtimes the sweep acts on: due, on a visible live monitor, not held for good. */
function sweepableFilter() {
  return and(
    eq(statusMonitorDowntimes.state, 'not_posted'),
    isNull(statusMonitorDowntimes.endedAt),
    // A group draft's downtimes post with the draft (`sweepableDraftFilter`).
    isNull(statusMonitorDowntimes.groupDraftId),
    or(
      isNull(statusMonitorDowntimes.postBlockedReason),
      notInArray(statusMonitorDowntimes.postBlockedReason, [...LASTING_BLOCK_REASONS])
    ),
    // A monitor on the public page: live and not hidden.
    exists(
      db
        .select({ one: sql`1` })
        .from(statusComponents)
        .where(
          and(
            eq(statusComponents.id, statusMonitorDowntimes.componentId),
            componentReadFilter('public')
          )
        )
    )
  )
}

/**
 * Open group drafts the sweep acts on: with a posting time, not held for
 * good, and at least one Not posted monitor still down on the public page.
 */
function sweepableDraftFilter() {
  return and(
    isNull(statusGroupDrafts.closedAt),
    isNotNull(statusGroupDrafts.postAt),
    or(
      isNull(statusGroupDrafts.postBlockedReason),
      notInArray(statusGroupDrafts.postBlockedReason, [...LASTING_BLOCK_REASONS])
    ),
    exists(
      db
        .select({ one: sql`1` })
        .from(statusMonitorDowntimes)
        .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
        .where(
          and(
            eq(statusMonitorDowntimes.groupDraftId, statusGroupDrafts.id),
            eq(statusMonitorDowntimes.state, 'not_posted'),
            isNull(statusMonitorDowntimes.endedAt),
            componentReadFilter('public')
          )
        )
    )
  )
}

const asDate = (value: Date | string | null | undefined): Date | null =>
  value == null ? null : value instanceof Date ? value : new Date(value)

/**
 * The escalation sweep's deadline: the earliest `post_at` among the downtimes
 * and group drafts it would act on, or null when there are none
 * (`deadlines.ts`). A row held back by the guard keeps its passed `post_at`,
 * so the sweep retries it each minute; one held for good
 * (`LASTING_BLOCK_REASONS`) is left out.
 */
export async function nextEscalationAt(): Promise<Date | null> {
  const [[row], [draft]] = await Promise.all([
    db
      .select({ at: sql<Date | string | null>`min(${statusMonitorDowntimes.postAt})` })
      .from(statusMonitorDowntimes)
      .where(sweepableFilter()),
    db
      .select({ at: sql<Date | string | null>`min(${statusGroupDrafts.postAt})` })
      .from(statusGroupDrafts)
      .where(sweepableDraftFilter()),
  ])
  const times = [asDate(row?.at), asDate(draft?.at)].filter((d): d is Date => d !== null)
  return times.length === 0 ? null : new Date(Math.min(...times.map((d) => d.getTime())))
}

/**
 * One sweep tick: try to post every due downtime, oldest first. A failure on
 * one row is logged and leaves it for the next tick; it never stops the rest.
 */
export async function runEscalationSweep(
  now: Date = new Date(),
  deps: EscalationDeps = {}
): Promise<Record<AutoPostOutcome, number>> {
  const [dueDowntimes, dueDrafts] = await Promise.all([
    db
      .select({
        id: statusMonitorDowntimes.id,
        held: sql<boolean>`${statusMonitorDowntimes.postBlockedReason} is not null`,
        postAt: statusMonitorDowntimes.postAt,
      })
      .from(statusMonitorDowntimes)
      .where(and(sweepableFilter(), lte(statusMonitorDowntimes.postAt, now)))
      // Rows the guard has not held back first, so a backlog of held rows
      // never starves a new outage of its turn.
      .orderBy(
        sql`${statusMonitorDowntimes.postBlockedReason} is not null`,
        statusMonitorDowntimes.postAt
      )
      .limit(SWEEP_BATCH),
    db
      .select({
        id: statusGroupDrafts.id,
        held: sql<boolean>`${statusGroupDrafts.postBlockedReason} is not null`,
        postAt: statusGroupDrafts.postAt,
      })
      .from(statusGroupDrafts)
      .where(and(sweepableDraftFilter(), lte(statusGroupDrafts.postAt, now)))
      .orderBy(sql`${statusGroupDrafts.postBlockedReason} is not null`, statusGroupDrafts.postAt)
      .limit(SWEEP_BATCH),
  ])
  const due = [
    ...dueDowntimes.map((row) => ({ ...row, draft: false })),
    ...dueDrafts.map((row) => ({ ...row, draft: true })),
  ]
    .sort(
      (a, b) =>
        Number(a.held) - Number(b.held) ||
        (asDate(a.postAt)?.getTime() ?? 0) - (asDate(b.postAt)?.getTime() ?? 0)
    )
    .slice(0, SWEEP_BATCH)
  const counts: Record<AutoPostOutcome, number> = {
    posted: 0,
    blocked: 0,
    rescheduled: 0,
    skipped: 0,
  }
  const queue = [...due]
  // A prober that did not answer once is not asked again this tick.
  const tickDeps: EscalationDeps = { timedOutSources: new Set(), ...deps }
  const worker = async () => {
    for (let item = queue.shift(); item !== undefined; item = queue.shift()) {
      try {
        counts[
          item.draft
            ? await autoPostGroupDraft(item.id as StatusGroupDraftId, now, tickDeps)
            : await autoPostDowntime(item.id as StatusMonitorDowntimeId, now, tickDeps)
        ]++
      } catch (err) {
        log.error(
          { err, [item.draft ? 'groupDraftId' : 'downtimeId']: item.id },
          'could not post a due monitor incident; retrying next tick'
        )
      }
    }
  }
  const workers = Math.min(deps.concurrency ?? SWEEP_CONCURRENCY, queue.length)
  await Promise.all(Array.from({ length: workers }, worker))
  return counts
}

/**
 * Post one due downtime with no person, through the unattended post guard.
 *
 * 1. Read the downtime and its monitor, and the sources and leases (they may
 *    live in the registry database), with no lock held.
 * 2. If checks 1 to 3 allow it, run one fresh check. A probe is asked of
 *    the confirming source's prober, so it leaves from the prober's
 *    addresses, and runs before any lock is taken: holding the monitor's rows
 *    through a wait of up to `freshCheckWaitMs` would hold back the Up
 *    verdict that should cancel the post. A heartbeat's is a read of its last
 *    ping, an inbound alert monitor's of its last alert, under the lock in
 *    step 3.
 * 3. Lock the monitor's state row and the downtime row, re-read both, and
 *    decide: still Not posted, still due at the same `post_at`, the check
 *    still the one probed, then the whole guard. A post that passes posts;
 *    one that fails is held back and the team told once per reason.
 */
export async function autoPostDowntime(
  id: StatusMonitorDowntimeId,
  now: Date = new Date(),
  deps: EscalationDeps = {}
): Promise<AutoPostOutcome> {
  const [snapshot] = await db
    .select({ downtime: statusMonitorDowntimes, monitor: statusComponents })
    .from(statusMonitorDowntimes)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
    .where(and(eq(statusMonitorDowntimes.id, id), componentReadFilter('team')))
  // One monitor of a group's shared incident posts with the group.
  if (snapshot?.downtime.groupDraftId) {
    return autoPostGroupDraft(snapshot.downtime.groupDraftId, now, deps)
  }
  if (!snapshot || !isDue(snapshot.downtime, now)) return 'skipped'
  const { downtime: seen, monitor: seenMonitor } = snapshot

  const push = pushSourceOf(seenMonitor.checkType)
  const pushConfirmed = push !== null && seen.confirmingSources.includes(push)
  const ingestAliveSince = pushConfirmed ? await readIngestAliveSince(now, deps) : null
  // A heartbeat's silence is trusted once ingest covers its window; an
  // inbound alert needs only ingest alive now to hear the Up that would end it.
  const pushAvailable =
    pushConfirmed &&
    (push === HEARTBEAT_SOURCE_ID
      ? ingestCoversDown({
          monitor: seenMonitor,
          confirmedAt: seen.confirmedAt ?? seen.startedAt,
          ingestAliveSince,
          now,
        })
      : ingestAliveSince !== null)
  const sourcesAvailable = await readSourceAvailability(
    seen.confirmingSources,
    now,
    deps,
    pushAvailable
  )
  const pre = checkPostPreconditions({
    monitor: guardMonitor(seenMonitor),
    downtime: seen,
    sourcesAvailable,
  })
  const probed =
    pre.ok && !push ? await runFreshCheck(seenMonitor, seen.confirmingSources, deps) : null
  const emailCap = pre.ok ? await readEmailCap(deps) : 0

  return retryOnDeadlock(() =>
    db.transaction(async (tx): Promise<AutoPostOutcome> => {
      const state = await lockMonitorState(tx, seen.componentId)
      const downtime = await lockDowntime(tx, id, seen.componentId)
      if (!downtime || !isDue(downtime, now)) return 'skipped'
      // Snoozed or rescheduled since it was read: the new time decides.
      if (downtime.postAt?.getTime() !== seen.postAt?.getTime()) return 'skipped'
      const monitor = await readMonitor(tx, seen.componentId)
      // A push-checked monitor's fresh check: its last ping or alert, read
      // under the state row lock a ping or alert takes to be stored.
      const freshCheck =
        !pre.ok || !push || !monitor
          ? probed
          : push === HEARTBEAT_SOURCE_ID
            ? heartbeatFreshCheck({
                monitor,
                lastPingAt: state?.lastPingAt ?? null,
                confirmedAt: downtime.confirmedAt ?? downtime.startedAt,
                now,
              })
            : inboundFreshCheck({
                lastAlertAt: state?.lastAlertAt ?? null,
                lastAlertVerdict: state?.lastAlertVerdict ?? null,
                staleMs: inboundStaleMs(monitor.checkConfig),
                now,
              })

      const facts: PostGuardFacts = {
        monitor: monitor ? guardMonitor(monitor) : null,
        downtime,
        sourcesAvailable,
        freshCheck,
        autoEmailsToday: null,
        emailCap,
      }
      const locked = checkPostPreconditions(facts)
      if (!locked.ok) {
        await holdBack(tx, downtime, monitor ?? seenMonitor, locked.reason)
        return 'blocked'
      }
      // The checks passed under the lock but not before it, or the check
      // changed since it was probed: decide on the next tick, with a probe.
      if (freshCheck === null || monitor?.configRevision !== seenMonitor.configRevision) {
        return 'skipped'
      }

      // The moment it posts, not when the tick began: fresh checks before it
      // may have taken a while.
      const postedAt = new Date()
      // One unattended post counts the cap at a time, so two monitors posting
      // together never both send the last email under it.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('status-auto-post-email-cap'))`)
      facts.autoEmailsToday = await countAutoPosts(tx, {
        since: postedAt.getTime() - EMAIL_CAP_WINDOW_MS,
        emailed: true,
      })
      const guard = evaluatePostGuard(facts)
      if (!guard.ok) {
        await holdBack(tx, downtime, monitor!, guard.reason)
        return 'blocked'
      }

      // Held while its sources could not be trusted (a lapsed lease, an open
      // breaker) and confirmed again now: like a fresh confirmation, Confirm
      // first gives the team the minimum hold before it posts.
      if (
        downtime.postBlockedReason === 'source_unavailable' &&
        monitor!.publishMode === 'confirm_first'
      ) {
        await tx
          .update(statusMonitorDowntimes)
          .set({
            postAt: initialPostAt(monitor!, downtime.startedAt, postedAt),
            postBlockedReason: null,
            updatedAt: postedAt,
          })
          .where(eq(statusMonitorDowntimes.id, downtime.id))
        return 'rescheduled'
      }

      const { incidentId, reopened, emailed } = await publishDowntime(tx, {
        downtime,
        monitor: monitor!,
        postedBy: null,
        notifySubscribers: guard.email,
        now: postedAt,
      })
      await emit(tx, statusMonitorAutoPosted, {
        payload: {
          componentId: monitor!.id,
          componentName: monitor!.name,
          downtimeId: downtime.id,
          incidentId,
          reopened,
          emailed,
          emailCapReached: !guard.email,
        },
        actor: { type: 'system' },
        entityId: monitor!.id,
        context: { source: 'monitor' },
      })
      await dampFlapping(tx, monitor!, postedAt)
      return 'posted'
    })
  )
}

/**
 * Post a Not posted incident now with no person, as a workflow's Post step
 * does. It brings the time to post forward to now and makes the same guarded
 * post the sweep makes at that time: a post the guard holds back is retried
 * each minute and the team is told why, as for Post automatically. One that
 * will never post without a person (no time to post) is left alone. A
 * monitor in a group's shared incident posts with its group.
 */
export async function postDowntimeUnattended(
  id: StatusMonitorDowntimeId,
  deps: EscalationDeps = {}
): Promise<AutoPostOutcome> {
  // A hidden monitor never posts: its outages are for the team only.
  const [monitor] = await db
    .select({
      visibility: statusComponents.visibility,
      groupDraftId: statusMonitorDowntimes.groupDraftId,
    })
    .from(statusMonitorDowntimes)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
    .where(and(eq(statusMonitorDowntimes.id, id), componentReadFilter('team')))
  if (!monitor || monitor.visibility === 'hidden') return 'skipped'
  const now = new Date()
  if (monitor.groupDraftId) return postGroupDraftUnattended(monitor.groupDraftId, now, deps)
  await db
    .update(statusMonitorDowntimes)
    .set({ postAt: now, updatedAt: now })
    .where(
      and(
        eq(statusMonitorDowntimes.id, id),
        eq(statusMonitorDowntimes.state, 'not_posted'),
        isNull(statusMonitorDowntimes.endedAt),
        gt(statusMonitorDowntimes.postAt, now)
      )
    )
  return autoPostDowntime(id, now, deps)
}

function isDue(downtime: DowntimeRow, now: Date): boolean {
  return (
    downtime.state === 'not_posted' &&
    downtime.endedAt === null &&
    downtime.postAt !== null &&
    downtime.postAt.getTime() <= now.getTime()
  )
}

/**
 * The guard held a post back. Stamp the reason, and tell the team ("Could
 * not verify, not posted") when it is a new reason, so a hold that lasts an
 * hour is one alert, not sixty. The sweep tries again the next minute.
 */
async function holdBack(
  tx: Transaction,
  downtime: DowntimeRow,
  monitor: ComponentRow,
  reason: StatusPostBlockedReason
): Promise<void> {
  if (downtime.postBlockedReason === reason) return
  await tx
    .update(statusMonitorDowntimes)
    .set({ postBlockedReason: reason, updatedAt: new Date() })
    .where(eq(statusMonitorDowntimes.id, downtime.id))
  await emit(tx, statusMonitorPostBlocked, {
    payload: {
      componentId: monitor.id,
      componentName: monitor.name,
      downtimeId: downtime.id,
      reason,
      postAt: downtime.postAt?.toISOString() ?? null,
    },
    actor: { type: 'system' },
    entityId: monitor.id,
    context: { source: 'monitor' },
  })
  log.info(
    { componentId: monitor.id, downtimeId: downtime.id, reason },
    'unattended post held back'
  )
}

export {
  EMAIL_CAP_WINDOW_MS,
  FLAP_AUTO_POSTS,
  FLAP_WINDOW_MS,
  type AutoPostOutcome,
  type EscalationDeps,
} from './status.monitor-autopost'
