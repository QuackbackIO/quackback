/**
 * What a monitor's transition does to its downtime: a Down opens a Not posted
 * downtime, resumes one that recovered minutes ago or carries on with one
 * still open; an Up closes it, and resolves the incident it posted when that
 * incident still resolves itself. Each writes its team event on the same
 * transaction. Called by `recordSourceVerdict` (status.monitor.ts) with the
 * monitor's state row locked, so the downtime row comes next in the lock
 * order, then the incident row, and the component row last.
 */
import type { StatusComponentId, StatusIncidentId, StatusMonitorDowntimeId } from '@quackback/ids'
import {
  and,
  desc,
  eq,
  gte,
  isNotNull,
  isNull,
  statusComponents,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorState,
  type StatusCheckSample,
  type StatusMonitorState,
  type Transaction,
} from '@/lib/server/db'
import { emit } from '@/lib/server/events/emit'
import { statusMonitorDown, statusMonitorUp } from '@/lib/server/events/catalogue'
import type { QuorumResult } from './status.quorum'
import { recompute } from './status.recompute'
import { applyIncidentUpdate } from './status.service'
import { initialDraft } from './status.monitor-draft'
import { monitorPublicWords } from './status.monitor-words'
import { scheduleLinkedReplies } from './status.linked-replies'

const MINUTE_MS = 60_000
/** The least time the team gets between a confirmed Down and an unattended post. */
export const MIN_HOLD_MS = 5 * MINUTE_MS
/**
 * A Not posted downtime that recovered less than this long ago resumes when
 * the monitor goes Down again, so a service down 4 minutes in every 6 still
 * posts.
 */
export const RESUME_WINDOW_MS = 10 * MINUTE_MS
/**
 * A new Down this soon after the monitor's incident resolved on its own
 * reopens that incident when it posts, instead of opening another.
 */
export const REOPEN_WINDOW_MS = 30 * MINUTE_MS

/**
 * When an unattended Not posted downtime posts: the later of `started_at` plus
 * the escalation window and `confirmed_at` plus the minimum hold. Customers
 * usually hear within the window, and the team always gets the hold, even
 * after a slow confirmation.
 */
export function computePostAt(startedAt: Date, confirmedAt: Date, escalationMinutes: number): Date {
  return new Date(
    Math.max(
      startedAt.getTime() + escalationMinutes * MINUTE_MS,
      confirmedAt.getTime() + MIN_HOLD_MS
    )
  )
}

/**
 * When a new downtime posts with no person: at confirmation for Post
 * automatically (the sweep's next tick, through the unattended post guard),
 * after the escalation window and minimum hold for Confirm first.
 */
export function initialPostAt(
  monitor: Pick<MonitorRow, 'publishMode' | 'escalationMinutes'>,
  startedAt: Date,
  confirmedAt: Date
): Date {
  return monitor.publishMode === 'post_automatically'
    ? confirmedAt
    : computePostAt(startedAt, confirmedAt, monitor.escalationMinutes)
}

/** The monitor settings that decide when a Not posted incident posts. */
type PostTiming = Pick<
  typeof statusComponents.$inferSelect,
  'publishMode' | 'escalationMinutes' | 'visibility'
>

/**
 * An edit that changes when an open Not posted incident would post moves its
 * posting time:
 * - a publish mode or escalation window edit: Post automatically posts on
 *   the sweep's next tick (through the unattended post guard), Confirm first
 *   waits the window from when it went Down. A Snooze is a person's choice
 *   and stays.
 * - a hidden monitor made visible mid-outage: the team still gets the
 *   minimum hold before it posts with no person.
 */
export async function reschedulePost(
  tx: Transaction,
  open: Pick<
    typeof statusMonitorDowntimes.$inferSelect,
    'id' | 'postAt' | 'snoozedUntil' | 'startedAt' | 'confirmedAt'
  >,
  before: PostTiming,
  after: PostTiming
): Promise<void> {
  const now = new Date()
  let postAt = open.postAt
  const timingChanged =
    before.publishMode !== after.publishMode || before.escalationMinutes !== after.escalationMinutes
  if (timingChanged && !open.snoozedUntil) {
    postAt = initialPostAt(after, open.startedAt, open.confirmedAt ?? open.startedAt)
  }
  if (before.visibility === 'hidden' && after.visibility !== 'hidden') {
    postAt = new Date(Math.max(postAt?.getTime() ?? 0, now.getTime() + MIN_HOLD_MS))
  }
  if (postAt?.getTime() === open.postAt?.getTime()) return
  await tx
    .update(statusMonitorDowntimes)
    .set({ postAt, updatedAt: now })
    .where(eq(statusMonitorDowntimes.id, open.id))
}

/** The monitor columns a transition reads. */
export type MonitorRow = Pick<
  typeof statusComponents.$inferSelect,
  | 'id'
  | 'name'
  | 'publicName'
  | 'publishMode'
  | 'checkType'
  | 'checkSources'
  | 'downQuorum'
  | 'escalationMinutes'
  | 'configRevision'
  | 'firstUpAt'
  | 'pausedAt'
>

/** The monitor went Down: open, resume or carry on with its downtime. */
export async function goDown(
  tx: Transaction,
  args: {
    monitor: MonitorRow
    quorum: QuorumResult
    /** The earliest first failed check among the sources that made the quorum. */
    startedAt: Date
    now: Date
    rootCause: string | null
    sample: StatusCheckSample | null
  }
): Promise<StatusMonitorDowntimeId> {
  const { monitor, quorum, startedAt, now, rootCause, sample } = args
  const componentId = monitor.id
  const downtimeColumns = {
    id: statusMonitorDowntimes.id,
    startedAt: statusMonitorDowntimes.startedAt,
    confirmedAt: statusMonitorDowntimes.confirmedAt,
    postAt: statusMonitorDowntimes.postAt,
  }

  // One downtime per outage: one still open (a posted one survives a check
  // edit) carries on; one that recovered minutes ago resumes.
  const [open] = await tx
    .select(downtimeColumns)
    .from(statusMonitorDowntimes)
    .where(
      and(
        eq(statusMonitorDowntimes.componentId, componentId),
        isNull(statusMonitorDowntimes.endedAt)
      )
    )
    .for('update')

  let downtime = open
  let resumed = false
  if (!downtime) {
    const [latest] = await tx
      .select({
        ...downtimeColumns,
        endedAt: statusMonitorDowntimes.endedAt,
        endReason: statusMonitorDowntimes.endReason,
        state: statusMonitorDowntimes.state,
        configRevision: statusMonitorDowntimes.configRevision,
      })
      .from(statusMonitorDowntimes)
      .where(
        and(
          eq(statusMonitorDowntimes.componentId, componentId),
          isNotNull(statusMonitorDowntimes.endedAt)
        )
      )
      .orderBy(desc(statusMonitorDowntimes.endedAt))
      .limit(1)
      .for('update')
    if (
      latest?.endedAt &&
      latest.state === 'not_posted' &&
      latest.endReason === 'recovered' &&
      latest.configRevision === monitor.configRevision &&
      now.getTime() - latest.endedAt.getTime() < RESUME_WINDOW_MS
    ) {
      await tx
        .update(statusMonitorDowntimes)
        // Judged afresh: a hold from before it recovered (the First Up
        // guard, which that recovery cleared) no longer applies.
        .set({ endedAt: null, endReason: null, postBlockedReason: null, updatedAt: now })
        .where(eq(statusMonitorDowntimes.id, latest.id))
      downtime = latest
      resumed = true
    }
  }
  if (!downtime) {
    const [created] = await tx
      .insert(statusMonitorDowntimes)
      .values({
        componentId,
        startedAt,
        confirmedAt: now,
        postAt: initialPostAt(monitor, startedAt, now),
        reopenIncidentId: await reopenCandidate(tx, componentId, now),
        state: 'not_posted',
        rootCause,
        sample,
        configRevision: monitor.configRevision,
        confirmingSources: quorum.downSourceIds,
        // The words visitors read, in the workspace's main language.
        ...initialDraft(monitor, await monitorPublicWords(tx)),
      })
      .returning(downtimeColumns)
    downtime = created
  }

  await tx
    .update(statusMonitorState)
    .set({
      state: 'down',
      stateChangedAt: now,
      confirmedAt: now,
      maintenanceHeldAt: null,
      quorumRequired: quorum.required,
      quorumTotal: quorum.total,
      quorumSourceIds: quorum.downSourceIds,
      updatedAt: now,
    })
    .where(eq(statusMonitorState.componentId, componentId))

  await emit(tx, statusMonitorDown, {
    payload: {
      version: 1,
      componentId,
      componentName: monitor.name,
      downtimeId: downtime.id,
      startedAt: downtime.startedAt.toISOString(),
      confirmedAt: (downtime.confirmedAt ?? now).toISOString(),
      postAt: downtime.postAt?.toISOString() ?? null,
      rootCause,
      confirmingSourceIds: quorum.downSourceIds,
      uncountedSourceIds: quorum.uncountedSourceIds,
      quorumRequired: quorum.required,
      quorumTotal: quorum.total,
      configRevision: monitor.configRevision,
      neverUp: monitor.firstUpAt === null,
      resumed,
    },
    actor: { type: 'system' },
    entityId: componentId,
    context: { source: 'monitor' },
  })
  return downtime.id
}

/**
 * The incident this monitor's last posted downtime opened, when it resolved
 * on its own (no person updated or edited it) within `REOPEN_WINDOW_MS` and
 * is still there. Its downtime row was locked by `goDown` (the latest ended).
 */
async function reopenCandidate(
  tx: Transaction,
  componentId: StatusComponentId,
  now: Date
): Promise<StatusIncidentId | null> {
  const [row] = await tx
    .select({ incidentId: statusIncidents.id })
    .from(statusMonitorDowntimes)
    .innerJoin(statusIncidents, eq(statusIncidents.id, statusMonitorDowntimes.incidentId))
    .where(
      and(
        eq(statusMonitorDowntimes.componentId, componentId),
        eq(statusMonitorDowntimes.state, 'posted'),
        isNull(statusIncidents.deletedAt),
        eq(statusIncidents.status, 'resolved'),
        eq(statusIncidents.autoResolve, true),
        gte(statusIncidents.resolvedAt, new Date(now.getTime() - REOPEN_WINDOW_MS))
      )
    )
    .orderBy(desc(statusIncidents.resolvedAt))
    .limit(1)
  return row?.incidentId ?? null
}

/**
 * The monitor came back Up (or Up for the first time): close its downtime.
 * A posted one's incident resolves when it still resolves itself
 * (`settlePostedRecovery`), and what the check published returns to Up.
 */
export async function goUp(
  tx: Transaction,
  args: {
    monitor: MonitorRow
    quorum: QuorumResult
    previousState: StatusMonitorState
    now: Date
  }
): Promise<StatusMonitorDowntimeId | null> {
  const { monitor, quorum, previousState, now } = args
  const componentId = monitor.id

  const [closed] = await tx
    .update(statusMonitorDowntimes)
    .set({ endedAt: now, endReason: 'recovered', updatedAt: now })
    .where(
      and(
        eq(statusMonitorDowntimes.componentId, componentId),
        isNull(statusMonitorDowntimes.endedAt)
      )
    )
    .returning({
      id: statusMonitorDowntimes.id,
      startedAt: statusMonitorDowntimes.startedAt,
      state: statusMonitorDowntimes.state,
      incidentId: statusMonitorDowntimes.incidentId,
    })

  await tx
    .update(statusMonitorState)
    .set({
      state: 'up',
      stateChangedAt: now,
      maintenanceHeldAt: null,
      quorumRequired: quorum.required,
      quorumTotal: quorum.total,
      quorumSourceIds: quorum.upSourceIds,
      updatedAt: now,
    })
    .where(eq(statusMonitorState.componentId, componentId))

  // The incident row, then the component: the lock order.
  const posted = closed?.state === 'posted'
  const incidentId = posted ? closed.incidentId : null
  const incidentResolved = await settlePostedRecovery(tx, {
    componentId,
    incidentId,
    name: monitor.publicName?.trim() || monitor.name,
  })

  // A Not posted incident that recovered on its own answers its linked
  // conversations once the resume window has passed without a new Down.
  if (closed && closed.state === 'not_posted') {
    await scheduleLinkedReplies(
      tx,
      { downtimeId: closed.id },
      { key: `${closed.id}:${now.getTime()}`, runAt: new Date(now.getTime() + RESUME_WINDOW_MS) }
    )
  }

  // The first Up arms the First Up guard; later ones keep the stamp.
  if (monitor.firstUpAt === null) {
    await tx
      .update(statusComponents)
      .set({ firstUpAt: now })
      .where(and(eq(statusComponents.id, componentId), isNull(statusComponents.firstUpAt)))
  }

  await emit(tx, statusMonitorUp, {
    payload: {
      version: 1,
      componentId,
      componentName: monitor.name,
      previousState,
      downtimeId: closed?.id ?? null,
      startedAt: closed?.startedAt.toISOString() ?? null,
      endedAt: now.toISOString(),
      incidentId,
      incidentResolved,
    },
    actor: { type: 'system' },
    entityId: componentId,
    context: { source: 'monitor' },
  })
  return closed?.id ?? null
}

/**
 * A posted downtime's monitor came back Up. Called by the Up transition with
 * the monitor's state and downtime rows locked; takes the incident row, then
 * the service.
 *
 * - An incident that still resolves itself (`auto_resolve`, no person has
 *   updated or edited it) resolves, with the recovery update. Its Resolved
 *   email follows the usual rules: on when the post emailed, held for an
 *   incident shorter than five minutes.
 * - Otherwise it stays as the team left it, and the Up event says so.
 *
 * Either way the check's published state returns to Up, and the page is
 * recomputed. Returns whether the incident resolved here.
 */
export async function settlePostedRecovery(
  tx: Transaction,
  args: { componentId: StatusComponentId; incidentId: StatusIncidentId | null; name: string }
): Promise<boolean> {
  let resolved = false
  if (args.incidentId) {
    const [incident] = await tx
      .select({
        id: statusIncidents.id,
        status: statusIncidents.status,
        autoResolve: statusIncidents.autoResolve,
      })
      .from(statusIncidents)
      .where(and(eq(statusIncidents.id, args.incidentId), isNull(statusIncidents.deletedAt)))
      .for('no key update')
    if (incident && incident.autoResolve && incident.status !== 'resolved') {
      await applyIncidentUpdate(
        tx,
        incident.id,
        { status: 'resolved', body: (await monitorPublicWords(tx)).recovered(args.name) },
        { principalId: null },
        { type: 'service', displayName: 'monitor' }
      )
      resolved = true
    }
  }
  await settlePublishedUp(tx, args.componentId, args.incidentId)
  return resolved
}

/** What the check published returns to Up, and the page follows. Components come last. */
export async function settlePublishedUp(
  tx: Transaction,
  componentId: StatusComponentId,
  incidentId: StatusIncidentId | null
): Promise<void> {
  const moved = await tx
    .update(statusComponents)
    .set({ publishedCheckState: 'up' })
    .where(
      and(eq(statusComponents.id, componentId), eq(statusComponents.publishedCheckState, 'down'))
    )
    .returning({ id: statusComponents.id })
  if (moved.length > 0) await recompute(componentId, tx, { source: 'monitor', incidentId })
}
