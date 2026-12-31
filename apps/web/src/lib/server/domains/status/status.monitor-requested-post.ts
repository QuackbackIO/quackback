/**
 * A post asked for with no person looking at the incident page: a workflow's
 * Post step, an API key or an AI assistant (the REST API and MCP). It posts
 * only as an unattended post: through the unattended post guard, with no
 * `posted_by`, resolving itself on recovery, and its email counted against
 * the daily auto-post email cap. A person posts with one click in the admin
 * (status.monitor-post.ts).
 *
 * A post the guard holds back comes back as a BLOCKED refusal naming why
 * (`never_up`, `check_passed`, ...), or `scheduled` when it waits for its
 * posting time (a person's Snooze, a minimum hold). Nothing is posted or
 * emailed then, but its posting time has come forward: one held for a reason
 * that can clear is tried again each minute and posts by itself once the
 * guard passes, as Post automatically would.
 *
 * - **Post**: `postDowntimeUnattended`; for the REST API and MCP,
 *   `postDowntimeGuarded`, which answers with the outcome.
 * - **Post as past incident**: a measured recovery only. The downtime ended
 *   because the monitor came back Up (not because its check was edited, or it
 *   was paused or deleted), the check it was confirmed on is still the
 *   monitor's, and the monitor had been Up on that check before it went Down
 *   (the First Up guard), so a wrong URL never becomes public history.
 */
import type { StatusMonitorDowntimeId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  isNull,
  lte,
  ne,
  or,
  sql,
  statusComponents,
  statusGroupDrafts,
  statusIncidents,
  statusMonitorDowntimes,
  type StatusPostBlockedReason,
  type Transaction,
} from '@/lib/server/db'
import { canSnoozeHold } from '@/lib/shared/status-monitor-alert'
import { emit } from '@/lib/server/events/emit'
import { statusMonitorAutoPosted } from '@/lib/server/events/catalogue'
import { componentReadFilter } from '@/lib/server/policy/status'
import {
  EMAIL_CAP_WINDOW_MS,
  countUnattendedEmails,
  guardMonitor,
  readEmailCap,
  type AutoPostOutcome,
  type EscalationDeps,
} from './status.monitor-autopost'
import { sameDown, type WorkflowDown } from './status.monitor-recovery'
import { autoPostDowntime } from './status.monitor-escalation'
import { postGroupDraftUnattended } from './status.monitor-group-escalation'
import { isPending, isRecoveredUnposted } from './status.monitor-group'
import { publishGroupDraft } from './status.monitor-group-post'
import {
  refusals,
  refuseGroupMember,
  refuseUnlessNotPosted,
  withLockedDowntime,
  type ComponentRow,
  type DowntimeRefusal,
  type DowntimeRow,
  type GuardedPostResult,
} from './status.monitor-locks'
import { publishDowntime } from './status.monitor-post'

/** Keep the original outage and its outcome locked through the checkpoint. */
export async function recoveredPost(tx: Transaction, down: WorkflowDown, outcome: AutoPostOutcome) {
  const [downtime] = await tx
    .select()
    .from(statusMonitorDowntimes)
    .where(sameDown(down))
    .for('share')
  if (!downtime || downtime.state === 'dismissed') return null
  const [draft] = downtime.groupDraftId
    ? await tx
        .select()
        .from(statusGroupDrafts)
        .where(
          and(eq(statusGroupDrafts.id, downtime.groupDraftId), isNull(statusGroupDrafts.closedAt))
        )
        .for('share')
    : [null]
  if (downtime.groupDraftId && !draft) return null

  // A group can post while this monitor is still waiting for its check.
  const pending = draft ?? downtime
  if (downtime.state === 'not_posted') {
    if (pending.snoozedBy && pending.snoozedUntil && pending.snoozedUntil > new Date()) return null
    if (!pending.incidentId) {
      if (!pending.postAt || !canSnoozeHold(pending.postBlockedReason)) return null
      // A fresh confirmation can reschedule the post. For a skipped probe,
      // only the minimum hold explains why we are still waiting.
      if (outcome === 'blocked' || outcome === 'rescheduled') return 'pending'
      if (
        outcome === 'skipped' &&
        pending.holdUntil &&
        pending.holdUntil > new Date() &&
        pending.postAt.getTime() === pending.holdUntil.getTime()
      )
        return 'pending'
      return null
    }
  }
  const incidentId = pending.incidentId
  if (!incidentId) return null
  const [incident] = await tx
    .select({ id: statusIncidents.id })
    .from(statusIncidents)
    .where(
      and(
        eq(statusIncidents.id, incidentId),
        isNull(statusIncidents.deletedAt),
        ne(statusIncidents.status, 'resolved')
      )
    )
    .for('share')
  if (!incident) return null
  return outcome === 'posted' ? 'posted' : 'already_posted'
}

/**
 * Post a Not posted incident now with no person, as a workflow's Post step,
 * an API key or an AI assistant does. It brings the time to post forward to
 * now and makes the same guarded post the sweep makes at that time: a post the guard holds back is retried each
 * minute and the team is told why, as for Post automatically. A monitor in a
 * group's shared incident posts with its group.
 *
 * The time to post stays where it is (`rescheduled`) when a person snoozed
 * it and the Snooze is still ahead, and comes forward only to the end of a
 * minimum hold a person's action gave it (`hold_until`: a dismissal undone, a
 * hidden monitor shown): those are for the team, and no automation cuts them
 * short. One that will never post without a person (no time to post) is
 * left alone (`skipped`).
 */
export async function postDowntimeUnattended(
  id: StatusMonitorDowntimeId,
  deps: EscalationDeps = {}
): Promise<AutoPostOutcome> {
  const target = deps.workflowPost
    ? and(sameDown(deps.workflowPost), eq(statusMonitorDowntimes.state, 'not_posted'))
    : eq(statusMonitorDowntimes.id, id)
  // A hidden monitor never posts: its outages are for the team only.
  const [monitor] = await db
    .select({
      visibility: statusComponents.visibility,
      groupDraftId: statusMonitorDowntimes.groupDraftId,
    })
    .from(statusMonitorDowntimes)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
    .where(and(target, componentReadFilter('team')))
  if (!monitor || monitor.visibility === 'hidden') return 'skipped'
  const now = new Date()
  if (monitor.groupDraftId) return postGroupDraftUnattended(monitor.groupDraftId, now, deps)
  const earliest = sql`greatest(${now.toISOString()}::timestamptz, coalesce(${statusMonitorDowntimes.holdUntil}, ${now.toISOString()}::timestamptz))`
  await db
    .update(statusMonitorDowntimes)
    .set({ postAt: earliest, updatedAt: now })
    .where(
      and(
        target,
        eq(statusMonitorDowntimes.state, 'not_posted'),
        isNull(statusMonitorDowntimes.endedAt),
        sql`${statusMonitorDowntimes.postAt} > ${earliest}`,
        // A workflow's own Snooze (no person) is not a hold: its later Post wins.
        or(
          isNull(statusMonitorDowntimes.snoozedBy),
          isNull(statusMonitorDowntimes.snoozedUntil),
          lte(statusMonitorDowntimes.snoozedUntil, now)
        )
      )
    )
  const outcome = await autoPostDowntime(id, now, deps)
  if (outcome !== 'skipped' || deps.workflowPost?.retry) return outcome
  const [row] = await db
    .select({ postAt: statusMonitorDowntimes.postAt })
    .from(statusMonitorDowntimes)
    .where(
      and(
        eq(statusMonitorDowntimes.id, id),
        eq(statusMonitorDowntimes.state, 'not_posted'),
        isNull(statusMonitorDowntimes.endedAt)
      )
    )
  return row?.postAt && row.postAt.getTime() > now.getTime() ? 'rescheduled' : outcome
}

interface GuardedPostOptions {
  /** Default true for Post, false for Post as past incident. */
  notifySubscribers?: boolean
}

/** A downtime, its monitor and its group draft, as the team sees them. */
async function readTarget(id: StatusMonitorDowntimeId) {
  const [row] = await db
    .select({ downtime: statusMonitorDowntimes, monitor: statusComponents })
    .from(statusMonitorDowntimes)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
    .where(and(eq(statusMonitorDowntimes.id, id), componentReadFilter('team')))
  if (!row) return null
  const [draft] = row.downtime.groupDraftId
    ? await db
        .select({
          postAt: statusGroupDrafts.postAt,
          postBlockedReason: statusGroupDrafts.postBlockedReason,
        })
        .from(statusGroupDrafts)
        .where(eq(statusGroupDrafts.id, row.downtime.groupDraftId))
    : [null]
  return { ...row, draft: draft ?? null }
}

/** What a person's Post would refuse before anything is tried. */
function refuseOngoing(target: Awaited<ReturnType<typeof readTarget>>): DowntimeRefusal | null {
  if (!target) return refusals.notFound()
  const refused = refuseUnlessNotPosted(target.downtime)
  if (refused) return refused
  if (target.downtime.endedAt) return refusals.recovered()
  if (target.monitor.visibility === 'hidden') return refusals.hidden()
  return null
}

/**
 * Post a monitor's ongoing Not posted incident through the unattended post
 * guard. A monitor in a group's shared incident posts with its group; the
 * answer is about this monitor.
 */
export async function postDowntimeGuarded(
  id: StatusMonitorDowntimeId,
  options: GuardedPostOptions = {},
  deps: EscalationDeps = {}
): Promise<GuardedPostResult> {
  const refused = refuseOngoing(await readTarget(id))
  if (refused) return refused
  const outcome = await postDowntimeUnattended(id, {
    ...deps,
    allowEmail: options.notifySubscribers !== false,
  })
  const after = await readTarget(id)
  if (!after) return refusals.notFound()
  const { downtime, draft } = after
  if (downtime.state === 'posted' && downtime.incidentId) {
    return outcome === 'posted'
      ? { ok: true, incidentId: downtime.incidentId, emailed: downtime.autoEmailed }
      : refusals.alreadyPosted(downtime.postedAt)
  }
  const stillRefused = refuseOngoing(after)
  if (stillRefused) return stillRefused
  const reason = draft ? draft.postBlockedReason : downtime.postBlockedReason
  const postAt = draft ? draft.postAt : downtime.postAt
  if (outcome === 'blocked' && reason) return refusals.blocked(reason, postAt)
  // Due, but the fresh check is still owed (it changed under the lock): the
  // sweep decides next minute.
  if (postAt && postAt.getTime() <= Date.now()) return refusals.blocked('not_checked', postAt)
  return refusals.blocked('scheduled', postAt)
}

/**
 * Why a recovered Not posted downtime may not become public history with no
 * person, or null when it may (see the module comment).
 */
export function pastIncidentHold(
  downtime: DowntimeRow,
  monitor: ComponentRow
): StatusPostBlockedReason | null {
  switch (downtime.endReason) {
    case 'recovered':
      break
    case 'paused':
      return 'paused'
    case 'deleted':
      return 'deleted'
    default:
      return 'config_changed'
  }
  const guarded = guardMonitor(monitor)
  if (guarded.checkType === 'manual') return 'not_monitored'
  if (guarded.hidden) return 'hidden'
  if (!guarded.verifiable) return 'not_verifiable'
  if (monitor.configRevision !== downtime.configRevision) return 'config_changed'
  if (!monitor.firstUpAt || monitor.firstUpAt.getTime() >= downtime.startedAt.getTime()) {
    return 'never_up'
  }
  if (downtime.confirmingSources.length === 0) return 'source_unavailable'
  return null
}

/** Whether an unattended post may email now: under the daily cap, counted one post at a time. */
async function underEmailCap(tx: Transaction, cap: number, now: Date): Promise<boolean> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('status-auto-post-email-cap'))`)
  return (await countUnattendedEmails(tx, now.getTime() - EMAIL_CAP_WINDOW_MS)) < cap
}

/**
 * Post a recovered Not posted incident as a resolved one, with no person:
 * only a measured recovery (`pastIncidentHold`). The email is off unless
 * asked for, and counted against the daily auto-post email cap when it is.
 * For a group's shared incident every recovered monitor must pass.
 */
export async function postDowntimeAsPastIncidentGuarded(
  id: StatusMonitorDowntimeId,
  options: GuardedPostOptions = {},
  deps: EscalationDeps = {}
): Promise<GuardedPostResult> {
  const wantsEmail = options.notifySubscribers === true
  // Read before any lock: the cap may live in settings read through the global db.
  const cap = wantsEmail ? await readEmailCap(deps) : 0

  return withLockedDowntime(
    id,
    async (tx, downtime, monitor) => {
      const refused = refuseUnlessNotPosted(downtime)
      if (refused) return refused
      if (!downtime.endedAt) return refusals.notRecovered()
      if (!monitor) return refusals.notFound()
      if (monitor.visibility === 'hidden') return refusals.hidden()
      const hold = pastIncidentHold(downtime, monitor)
      if (hold) return refusals.blocked(hold, null)
      const now = new Date()
      const email = wantsEmail && (await underEmailCap(tx, cap, now))
      const { incidentId, emailed } = await publishDowntime(tx, {
        downtime,
        monitor,
        postedBy: null,
        notifySubscribers: email,
        past: true,
        now,
      })
      await emitAutoPosted(tx, {
        monitor,
        downtime,
        incidentId,
        emailed,
        capReached: wantsEmail && !email,
      })
      return { ok: true, incidentId, emailed }
    },
    async (tx, draft, members, target) => {
      const refused = refuseGroupMember(target)
      if (refused) return refused
      if (members.some(isPending)) return refusals.notRecovered()
      if (draft.incidentId) return refusals.alreadyPosted(null)
      const recovered = members.filter(isRecoveredUnposted)
      if (!recovered.some((m) => m.downtime.id === target.downtime.id)) {
        return refusals.notFound()
      }
      for (const m of recovered) {
        const hold = pastIncidentHold(m.downtime, m.monitor)
        if (hold) return refusals.blocked(hold, null)
      }
      const now = new Date()
      const email = wantsEmail && (await underEmailCap(tx, cap, now))
      const { incidentId, emailed } = await publishGroupDraft(tx, {
        draft,
        down: [],
        recovered,
        stillPending: false,
        postedBy: null,
        notifySubscribers: email,
        past: true,
        now,
      })
      await emitAutoPosted(tx, {
        monitor: target.monitor,
        downtime: target.downtime,
        incidentId,
        emailed,
        capReached: wantsEmail && !email,
        groupDraftId: draft.id,
        componentIds: recovered.map((m) => m.monitor.id),
      })
      return { ok: true, incidentId, emailed }
    }
  )
}

async function emitAutoPosted(
  tx: Transaction,
  args: {
    monitor: ComponentRow
    downtime: DowntimeRow
    incidentId: string
    emailed: boolean
    capReached: boolean
    groupDraftId?: string
    componentIds?: string[]
  }
) {
  await emit(tx, statusMonitorAutoPosted, {
    payload: {
      componentId: args.monitor.id,
      componentName: args.monitor.name,
      downtimeId: args.downtime.id,
      incidentId: args.incidentId,
      reopened: false,
      emailed: args.emailed,
      emailCapReached: args.capReached,
      pastIncident: true,
      ...(args.groupDraftId
        ? { groupDraftId: args.groupDraftId, componentIds: args.componentIds }
        : {}),
    },
    actor: { type: 'system' },
    entityId: args.monitor.id,
    context: { source: 'monitor' },
  })
}
