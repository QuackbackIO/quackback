/**
 * The escalation sweep's work on a group's shared incident
 * (status.monitor-group.ts): post it with no person once its draft is due,
 * through the unattended post guard for each of its monitors.
 *
 * Lock order as for every monitor path, under `withLockedDraft`: the
 * monitors' state rows in id order, then their downtime rows, then the
 * draft, then the incident, then services. No call here touches the global
 * `db` inside a transaction.
 */
import type { StatusGroupDraftId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  lte,
  or,
  sql,
  statusGroupDrafts,
  statusMonitorDowntimes,
  statusMonitorState,
  type StatusPostBlockedReason,
  type Transaction,
} from '@/lib/server/db'
import { emit } from '@/lib/server/events/emit'
import { statusMonitorAutoPosted, statusMonitorPostBlocked } from '@/lib/server/events/catalogue'
import { logger } from '@/lib/server/logger'
import {
  EMAIL_CAP_WINDOW_MS,
  countUnattendedEmails,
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
import { isHeldByMaintenance } from './status.maintenance-hold'
import { inboundFreshCheck, inboundStaleMs } from './status.inbound-alert'
import {
  readIngestAliveSince,
  readSourceAvailability,
  runFreshCheck,
} from './status.monitor-guard-facts'
import {
  draftMembers,
  incidentStillOpen,
  isPending,
  isRecoveredUnposted,
  type GroupDraftRow,
  type GroupMember,
} from './status.monitor-group'
import { joinPostedIncident, moveToNewDraft, publishGroupDraft } from './status.monitor-group-post'
import { matchesDown } from './status.monitor-recovery'
import { withLockedDraft } from './status.monitor-locks'
import { HEARTBEAT_SOURCE_ID, pushSourceOf } from './status.monitor-sources'
import { initialPostAt, strictestMode } from './status.monitor-timing'

const log = logger.child({ component: 'status-escalation' })

/** What was found about one monitor before the locks: its sources and its fresh check. */
interface MemberCheck {
  sourcesAvailable: Record<string, boolean>
  /** A probed monitor's fresh check; null when checks 1 to 3 held it or for a push-checked one. */
  probed: Awaited<ReturnType<typeof runFreshCheck>> | null
  preOk: boolean
  configRevision: number
}

export function isDraftDue(draft: GroupDraftRow, now: Date): boolean {
  return draft.closedAt === null && draft.postAt !== null && draft.postAt.getTime() <= now.getTime()
}

/**
 * Post a group's shared incident with no person, through the unattended post
 * guard, which runs for each of its monitors still down:
 *
 * - It posts when at least one passes the whole guard: the incident shows
 *   those monitors Down, and only those. Monitors the guard holds back are
 *   left out and stay Not posted; the sweep tries them again, and they join
 *   the incident once they pass. Monitors that recovered before it posted
 *   never passed the guard: they leave the draft as Not posted incidents of
 *   their own, for a person to post as past incidents or dismiss.
 * - Once posted, a monitor that went Down later joins the open incident the
 *   same way ("This also affects X"). If that incident was resolved or
 *   deleted meanwhile, the monitors move to the group's live draft and are
 *   judged afresh there.
 * - When none passes, nothing posts and the team is told why, once per
 *   reason.
 *
 * As for one monitor, the sources and fresh checks are read before any
 * lock, and the decision is made under the locks (`withLockedDraft`).
 */
export async function autoPostGroupDraft(
  id: StatusGroupDraftId,
  now: Date = new Date(),
  deps: EscalationDeps = {}
): Promise<AutoPostOutcome> {
  const [seenDraft] = await db.select().from(statusGroupDrafts).where(eq(statusGroupDrafts.id, id))
  const post = deps.workflowPost
  if (!seenDraft || !isDraftDue(seenDraft, now) || (post?.retry && seenDraft.incidentId))
    return 'skipped'
  const seenPending = (await draftMembers(db, id)).filter(isPending)
  if (seenPending.length === 0) return 'skipped'

  const ingestAliveSince = seenPending.some((m) => pushSourceOf(m.monitor.checkType))
    ? await readIngestAliveSince(now, deps)
    : null
  // The Down votes each monitor needs, so its fresh check follows its quorum.
  const quorums = await db
    .select({
      componentId: statusMonitorState.componentId,
      required: statusMonitorState.quorumRequired,
    })
    .from(statusMonitorState)
    .where(
      inArray(
        statusMonitorState.componentId,
        seenPending.map((m) => m.monitor.id)
      )
    )
  const requiredOf = new Map(quorums.map((q) => [q.componentId as string, q.required]))
  const checks = new Map<string, MemberCheck>()
  await Promise.all(
    seenPending.map(async ({ downtime, monitor }) => {
      const push = pushSourceOf(monitor.checkType)
      // A heartbeat's silence is trusted once ingest covers its window; an
      // inbound alert needs only ingest alive now to hear the Up that would end it.
      const pushAvailable =
        push !== null &&
        downtime.confirmingSources.includes(push) &&
        (push === HEARTBEAT_SOURCE_ID
          ? ingestCoversDown({
              monitor,
              confirmedAt: downtime.confirmedAt ?? downtime.startedAt,
              ingestAliveSince,
              now,
            })
          : ingestAliveSince !== null)
      const sourcesAvailable = await readSourceAvailability(
        downtime.confirmingSources,
        now,
        deps,
        pushAvailable
      )
      const pre = checkPostPreconditions({
        monitor: guardMonitor(monitor),
        downtime,
        sourcesAvailable,
        inMaintenance: await isHeldByMaintenance(db, monitor.id, now),
      })
      const probed =
        pre.ok && !push
          ? await runFreshCheck(
              monitor,
              downtime.confirmingSources,
              deps,
              requiredOf.get(monitor.id) ?? null
            )
          : null
      checks.set(downtime.id, {
        // The probes may have waited: a source lost meanwhile is seen before the post.
        sourcesAvailable:
          probed === null
            ? sourcesAvailable
            : await readSourceAvailability(
                downtime.confirmingSources,
                new Date(),
                deps,
                pushAvailable
              ),
        probed,
        preOk: pre.ok,
        configRevision: monitor.configRevision,
      })
    })
  )
  const emailCap =
    !seenDraft.incidentId && [...checks.values()].some((c) => c.preOk)
      ? await readEmailCap(deps)
      : 0

  return withLockedDraft(id, async (tx, draft, members): Promise<AutoPostOutcome> => {
    if (!isDraftDue(draft, now)) return 'skipped'
    // Snoozed or rescheduled since it was read: the new time decides.
    if (draft.postAt?.getTime() !== seenDraft.postAt?.getTime()) return 'skipped'
    const pending = members.filter(isPending)
    if (!pending.length || (post?.retry && draft.incidentId)) return 'skipped'
    if (post && !pending.some((m) => matchesDown(m.downtime, post))) return 'skipped'

    // Monitors whose fresh check is still owed stay Not posted: the draft stays due.
    const { verified, held, unsure } = await judgeMembers(tx, pending, checks, now)
    const hold = draftHold(held, unsure)
    if (verified.length === 0) {
      if (!hold) return 'skipped'
      await holdBackDraft(tx, draft, hold.member, hold.reason)
      return 'blocked'
    }
    const postedAt = new Date()
    const stillPending = verified.length < pending.length

    if (draft.incidentId) {
      if (!(await incidentStillOpen(tx, draft.incidentId))) {
        await moveToNewDraft(tx, draft, pending, postedAt)
        return 'rescheduled'
      }
      await joinPostedIncident(tx, {
        draft,
        joiners: verified,
        stillPending,
        postedBy: null,
        now: postedAt,
      })
      await releaseRecovered(tx, members, postedAt)
      if (hold) await holdBackDraft(tx, draft, hold.member, hold.reason)
      return 'posted'
    }

    // Held while its sources could not be trusted and confirmed again now:
    // Confirm first gives the team the minimum hold before it posts.
    const publishMode = strictestMode(pending.map((m) => m.monitor))
    if (draft.postBlockedReason === 'source_unavailable' && publishMode === 'confirm_first') {
      const postAt = Math.min(
        ...verified.map((m) =>
          initialPostAt(
            { publishMode, escalationMinutes: m.monitor.escalationMinutes },
            m.downtime.startedAt,
            postedAt
          ).getTime()
        )
      )
      await tx
        .update(statusGroupDrafts)
        .set({ postAt: new Date(postAt), postBlockedReason: null, updatedAt: postedAt })
        .where(eq(statusGroupDrafts.id, draft.id))
      return 'rescheduled'
    }

    // One unattended post counts the cap at a time.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('status-auto-post-email-cap'))`)
    const sent = await countUnattendedEmails(tx, postedAt.getTime() - EMAIL_CAP_WINDOW_MS)
    const capReached = sent >= emailCap
    const email = !capReached && deps.allowEmail !== false
    const lead = verified[0]
    // Only monitors that passed the guard are posted or named.
    const { incidentId, reopened, emailed } = await publishGroupDraft(tx, {
      draft,
      down: verified,
      recovered: [],
      stillPending,
      postedBy: null,
      notifySubscribers: email,
      now: postedAt,
    })
    await releaseRecovered(tx, members, postedAt)
    await emit(tx, statusMonitorAutoPosted, {
      payload: {
        componentId: lead.monitor.id,
        componentName: lead.monitor.name,
        downtimeId: lead.downtime.id,
        incidentId,
        reopened,
        emailed,
        emailCapReached: capReached,
        groupDraftId: draft.id,
        componentIds: verified.map((m) => m.monitor.id),
      },
      actor: { type: 'system' },
      entityId: lead.monitor.id,
      context: { source: 'monitor' },
    })
    for (const m of verified) await dampFlapping(tx, m.monitor, postedAt)
    if (hold) await holdBackDraft(tx, draft, hold.member, hold.reason)
    return 'posted'
  })
}

/**
 * A workflow's, API key's or AI assistant's Post on a monitor of a group's
 * shared incident: the draft holds the time to post, so it comes forward to
 * now and the whole group posts through the guard (`autoPostGroupDraft`).
 * As for one monitor (`postDowntimeUnattended`), a person's Snooze still
 * ahead keeps the time and a minimum hold (`hold_until`) is kept
 * (`rescheduled`); a
 * draft that will never post without a person (no time to post) is left
 * alone.
 */
export async function postGroupDraftUnattended(
  id: StatusGroupDraftId,
  now: Date,
  deps: EscalationDeps
): Promise<AutoPostOutcome> {
  const post = deps.workflowPost
  const earliest = sql`greatest(${now.toISOString()}::timestamptz, coalesce(${statusGroupDrafts.holdUntil}, ${now.toISOString()}::timestamptz))`
  const bringForward = (tx: Pick<Transaction, 'update'>) =>
    tx
      .update(statusGroupDrafts)
      .set({ postAt: earliest, updatedAt: now })
      .where(
        and(
          eq(statusGroupDrafts.id, id),
          isNull(statusGroupDrafts.closedAt),
          sql`${statusGroupDrafts.postAt} > ${earliest}`,
          or(
            isNull(statusGroupDrafts.snoozedBy),
            isNull(statusGroupDrafts.snoozedUntil),
            lte(statusGroupDrafts.snoozedUntil, now)
          )
        )
      )
  if (post) {
    // Recovery must not shorten another monitor's confirmation window.
    const current = await withLockedDraft(id, async (tx, draft, members) => {
      if (draft.closedAt || (post.retry && draft.incidentId)) return false
      if (!members.some((m) => isPending(m) && matchesDown(m.downtime, post))) return false
      await bringForward(tx)
      return true
    })
    if (!current) return 'skipped'
  } else await bringForward(db)
  const outcome = await autoPostGroupDraft(id, now, deps)
  if (outcome !== 'skipped' || post?.retry) return outcome
  const [draft] = await db
    .select({ postAt: statusGroupDrafts.postAt })
    .from(statusGroupDrafts)
    .where(and(eq(statusGroupDrafts.id, id), isNull(statusGroupDrafts.closedAt)))
  return draft?.postAt && draft.postAt.getTime() > now.getTime() ? 'rescheduled' : outcome
}

/**
 * A posted draft's monitors that recovered before it posted leave it, each a
 * recovered Not posted incident of its own that a person can post as a past
 * incident or dismiss. Left in a posted draft, nothing could post them.
 */
async function releaseRecovered(
  tx: Transaction,
  members: readonly GroupMember[],
  now: Date
): Promise<void> {
  const ids = members.filter(isRecoveredUnposted).map((m) => m.downtime.id)
  if (ids.length === 0) return
  await tx
    .update(statusMonitorDowntimes)
    .set({ groupDraftId: null, updatedAt: now })
    .where(inArray(statusMonitorDowntimes.id, ids))
}

/**
 * The unattended post guard for each Not posted monitor of a locked draft:
 * `verified` pass it all, `held` fail it (with the reason), `unsure` need a
 * fresh check this tick did not run (it attached after the probes, or its
 * check changed since) and are tried next tick.
 */
async function judgeMembers(
  tx: Transaction,
  pending: readonly GroupMember[],
  checks: ReadonlyMap<string, MemberCheck>,
  now: Date
): Promise<{
  verified: GroupMember[]
  held: Array<{ member: GroupMember; reason: StatusPostBlockedReason }>
  unsure: GroupMember[]
}> {
  const verified: GroupMember[] = []
  const held: Array<{ member: GroupMember; reason: StatusPostBlockedReason }> = []
  const unsure: GroupMember[] = []
  const states = await tx
    .select({
      componentId: statusMonitorState.componentId,
      lastPingAt: statusMonitorState.lastPingAt,
      lastAlertAt: statusMonitorState.lastAlertAt,
      lastAlertVerdict: statusMonitorState.lastAlertVerdict,
    })
    .from(statusMonitorState)
    .where(
      inArray(
        statusMonitorState.componentId,
        pending.map((m) => m.monitor.id)
      )
    )
  const stateOf = new Map(states.map((s) => [s.componentId as string, s]))
  for (const member of pending) {
    const { downtime, monitor } = member
    const check = checks.get(downtime.id)
    if (!check) {
      unsure.push(member)
      continue
    }
    // A push-checked monitor's fresh check: its last ping or alert, read
    // under the state row lock a ping or alert takes to be stored.
    const push = pushSourceOf(monitor.checkType)
    const state = stateOf.get(monitor.id)
    const freshCheck = !push
      ? check.probed
      : !check.preOk
        ? null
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
      monitor: guardMonitor(monitor),
      downtime,
      sourcesAvailable: check.sourcesAvailable,
      inMaintenance: await isHeldByMaintenance(tx, monitor.id, new Date()),
      freshCheck,
      // The email cap is the group's, counted once it posts.
      autoEmailsToday: 0,
      emailCap: 1,
    }
    const pre = checkPostPreconditions(facts)
    if (!pre.ok) {
      held.push({ member, reason: pre.reason })
      continue
    }
    if (freshCheck === null || monitor.configRevision !== check.configRevision) {
      unsure.push(member)
      continue
    }
    const guard = evaluatePostGuard(facts)
    if (guard.ok) verified.push(member)
    else held.push({ member, reason: guard.reason })
  }
  return { verified, held, unsure }
}

/**
 * The reason a draft is held for, from its monitors the guard held. A reason
 * that holds for good (`LASTING_BLOCK_REASONS`, which the sweep stops
 * retrying) only when it holds every monitor still waiting; otherwise one
 * that clears, so one monitor never Up does not strand the others.
 */
function draftHold(
  held: ReadonlyArray<{ member: GroupMember; reason: StatusPostBlockedReason }>,
  unsure: readonly GroupMember[]
): { member: GroupMember; reason: StatusPostBlockedReason } | null {
  if (held.length === 0) return null
  const passing = held.find((h) => !LASTING_BLOCK_REASONS.includes(h.reason))
  if (passing) return passing
  return unsure.length > 0 ? { member: unsure[0], reason: 'not_checked' } : held[0]
}

/**
 * The guard held a group's post back: stamp the reason on the draft, and
 * tell the team when it is a new one, naming the monitor that held it.
 */
async function holdBackDraft(
  tx: Transaction,
  draft: GroupDraftRow,
  member: GroupMember,
  reason: StatusPostBlockedReason
): Promise<void> {
  if (draft.postBlockedReason === reason) return
  await tx
    .update(statusGroupDrafts)
    .set({ postBlockedReason: reason, updatedAt: new Date() })
    .where(eq(statusGroupDrafts.id, draft.id))
  await emit(tx, statusMonitorPostBlocked, {
    payload: {
      componentId: member.monitor.id,
      componentName: member.monitor.name,
      downtimeId: member.downtime.id,
      reason,
      postAt: draft.postAt?.toISOString() ?? null,
      groupDraftId: draft.id,
    },
    actor: { type: 'system' },
    entityId: member.monitor.id,
    context: { source: 'monitor' },
  })
  log.info(
    { componentId: member.monitor.id, groupDraftId: draft.id, reason },
    'unattended group post held back'
  )
}
