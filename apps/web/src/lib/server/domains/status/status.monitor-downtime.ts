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
  statusGroupDrafts,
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
import { initialDraft, publicNameOf } from './status.monitor-draft'
import { monitorPublicWords } from './status.monitor-words'
import { scheduleLinkedReplies } from './status.linked-replies'
import { carryLinksToDowntime } from './status.conversation-link-writes'
import { liveDraftFor, settleDraftOnAttach, sharedGroupOf } from './status.monitor-group'
import { settleGroupRecovery, settlePostedRecovery } from './status.monitor-settle'

import {
  MIN_HOLD_MS,
  REOPEN_WINDOW_MS,
  RESUME_WINDOW_MS,
  initialPostAt,
} from './status.monitor-timing'

export {
  MIN_HOLD_MS,
  RESUME_WINDOW_MS,
  REOPEN_WINDOW_MS,
  computePostAt,
  initialPostAt,
} from './status.monitor-timing'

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
    'id' | 'postAt' | 'snoozedUntil' | 'startedAt' | 'confirmedAt' | 'groupDraftId'
  >,
  before: PostTiming,
  after: PostTiming
): Promise<void> {
  // A downtime in a group draft has no posting time of its own: the draft's
  // stays, set from every monitor in it when one attaches.
  if (open.groupDraftId) return
  const now = new Date()
  let postAt = open.postAt
  const timingChanged =
    before.publishMode !== after.publishMode || before.escalationMinutes !== after.escalationMinutes
  if (timingChanged && !open.snoozedUntil) {
    postAt = initialPostAt(after, open.startedAt, open.confirmedAt ?? open.startedAt)
  }
  let holdUntil: Date | undefined
  if (before.visibility === 'hidden' && after.visibility !== 'hidden') {
    holdUntil = new Date(now.getTime() + MIN_HOLD_MS)
    postAt = new Date(Math.max(postAt?.getTime() ?? 0, holdUntil.getTime()))
  }
  if (postAt?.getTime() === open.postAt?.getTime() && !holdUntil) return
  await tx
    .update(statusMonitorDowntimes)
    .set({ postAt, ...(holdUntil ? { holdUntil } : {}), updatedAt: now })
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
  | 'groupId'
  | 'visibility'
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
    groupDraftId: statusMonitorDowntimes.groupDraftId,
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
  // When it posts: the downtime's own time, or its group draft's.
  let postAt = open?.postAt ?? null
  let joinedGroup = false
  // A downtime this Down would have resumed but for a group change; the
  // conversations waiting on it follow the monitor to the new one.
  let carryFrom: StatusMonitorDowntimeId | null = null
  if (open?.groupDraftId) {
    const [draft] = await tx
      .select({ postAt: statusGroupDrafts.postAt })
      .from(statusGroupDrafts)
      .where(eq(statusGroupDrafts.id, open.groupDraftId))
    postAt = draft?.postAt ?? null
  }
  if (!downtime) {
    const [latest] = await tx
      .select({
        ...downtimeColumns,
        endedAt: statusMonitorDowntimes.endedAt,
        endReason: statusMonitorDowntimes.endReason,
        state: statusMonitorDowntimes.state,
        configRevision: statusMonitorDowntimes.configRevision,
        groupId: statusMonitorDowntimes.groupId,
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
    // A monitor moved into, out of or between groups since that downtime
    // opened goes Down afresh, so it takes part in its new group's incident.
    const sameGroup = latest?.groupId === monitor.groupId
    // A downtime in a group draft resumes only while the draft is open; a
    // closed one's group has moved on, and the Down attaches afresh.
    const [latestDraft] =
      sameGroup && latest?.groupDraftId
        ? await tx
            .select()
            .from(statusGroupDrafts)
            .where(
              and(eq(statusGroupDrafts.id, latest.groupDraftId), isNull(statusGroupDrafts.closedAt))
            )
            .for('update')
        : []
    const recentlyRecovered =
      latest?.endedAt &&
      latest.state === 'not_posted' &&
      latest.endReason === 'recovered' &&
      latest.configRevision === monitor.configRevision &&
      now.getTime() - latest.endedAt.getTime() < RESUME_WINDOW_MS
    if (recentlyRecovered && !sameGroup) carryFrom = latest.id
    if (recentlyRecovered && sameGroup && (!latest.groupDraftId || latestDraft)) {
      await tx
        .update(statusMonitorDowntimes)
        // Judged afresh: a hold from before it recovered (the First Up
        // guard, which that recovery cleared) no longer applies, and the
        // guard trusts the sources that confirmed it now, from now (a
        // heartbeat's ping before this Down is not one after it).
        .set({
          endedAt: null,
          endReason: null,
          postBlockedReason: null,
          confirmedAt: now,
          confirmingSources: quorum.downSourceIds,
          // What this Down says went wrong, not what the last one said.
          rootCause,
          sample,
          // One that left a posted group draft has no time of its own yet.
          ...(latestDraft || latest.postAt
            ? {}
            : { postAt: initialPostAt(monitor, latest.startedAt, now) }),
          updatedAt: now,
        })
        .where(eq(statusMonitorDowntimes.id, latest.id))
      downtime = { ...latest, confirmedAt: now }
      resumed = true
      postAt = latestDraft
        ? await settleDraftOnAttach(tx, latestDraft, now)
        : (latest.postAt ?? initialPostAt(monitor, latest.startedAt, now))
    }
  }
  const groupId = downtime ? null : await sharedGroupOf(tx, monitor)
  if (!downtime && groupId) {
    // The group's shared incident: its decisions live on the draft.
    const { draft, created: opened } = await liveDraftFor(tx, groupId, now)
    const [created] = await tx
      .insert(statusMonitorDowntimes)
      .values({
        componentId,
        startedAt,
        confirmedAt: now,
        groupDraftId: draft.id,
        groupId: monitor.groupId,
        state: 'not_posted',
        rootCause,
        sample,
        configRevision: monitor.configRevision,
        confirmingSources: quorum.downSourceIds,
      })
      .returning(downtimeColumns)
    downtime = created
    joinedGroup = !opened
    postAt = await settleDraftOnAttach(tx, draft, now)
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
        groupId: monitor.groupId,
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
    postAt = created.postAt
  }
  if (carryFrom) await carryLinksToDowntime(tx, carryFrom, downtime.id)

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
      postAt: postAt?.toISOString() ?? null,
      rootCause,
      confirmingSourceIds: quorum.downSourceIds,
      uncountedSourceIds: quorum.uncountedSourceIds,
      quorumRequired: quorum.required,
      quorumTotal: quorum.total,
      configRevision: monitor.configRevision,
      neverUp: monitor.firstUpAt === null,
      resumed,
      // In a group's shared incident: its draft, and whether another
      // monitor of the group went Down first.
      ...(downtime.groupDraftId ? { groupDraftId: downtime.groupDraftId, joinedGroup } : {}),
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
      groupDraftId: statusMonitorDowntimes.groupDraftId,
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
  const incidentResolved =
    posted && closed.groupDraftId
      ? await settleGroupRecovery(tx, { draftId: closed.groupDraftId, componentId, incidentId })
      : await settlePostedRecovery(tx, {
          componentId,
          incidentId,
          names: [publicNameOf(monitor)],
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
