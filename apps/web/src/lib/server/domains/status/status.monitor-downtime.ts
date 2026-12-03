/**
 * What a monitor's transition does to its downtime: a Down opens a Not posted
 * downtime, resumes one that recovered minutes ago or carries on with one
 * still open; an Up closes it. Each writes its team event on the same
 * transaction. Called by `recordSourceVerdict` (status.monitor.ts) with the
 * monitor's state row locked, so the downtime row comes next in the lock
 * order and the component row last.
 */
import type { StatusMonitorDowntimeId } from '@quackback/ids'
import {
  and,
  desc,
  eq,
  isNotNull,
  isNull,
  statusComponents,
  statusMonitorDowntimes,
  statusMonitorState,
  type StatusCheckSample,
  type StatusMonitorState,
  type Transaction,
} from '@/lib/server/db'
import { emit } from '@/lib/server/events/emit'
import { statusMonitorDown, statusMonitorUp } from '@/lib/server/events/catalogue'
import type { QuorumResult } from './status.quorum'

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

/** The monitor columns a transition reads. */
export type MonitorRow = Pick<
  typeof statusComponents.$inferSelect,
  | 'id'
  | 'name'
  | 'publicName'
  | 'checkType'
  | 'checkSources'
  | 'downQuorum'
  | 'escalationMinutes'
  | 'configRevision'
  | 'firstUpAt'
  | 'pausedAt'
>

/** The draft a Not posted incident starts with, in the words visitors read. */
function draftFor(monitor: MonitorRow) {
  const name = monitor.publicName?.trim() || monitor.name
  return {
    draftTitle: `${name} is down`,
    draftBody: `We are investigating an issue with ${name} and will share an update soon.`,
  }
}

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
        .set({ endedAt: null, endReason: null, updatedAt: now })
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
        postAt: computePostAt(startedAt, now, monitor.escalationMinutes),
        state: 'not_posted',
        rootCause,
        sample,
        configRevision: monitor.configRevision,
        confirmingSources: quorum.downSourceIds,
        ...draftFor(monitor),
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
      quorumRequired: quorum.required,
      quorumTotal: quorum.total,
      quorumSourceIds: quorum.downSourceIds,
      updatedAt: now,
    })
    .where(eq(statusMonitorState.componentId, componentId))

  await emit(tx, statusMonitorDown, {
    payload: {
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

/** The monitor came back Up (or Up for the first time): close its downtime. */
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
    .returning({ id: statusMonitorDowntimes.id, startedAt: statusMonitorDowntimes.startedAt })

  await tx
    .update(statusMonitorState)
    .set({
      state: 'up',
      stateChangedAt: now,
      quorumRequired: quorum.required,
      quorumTotal: quorum.total,
      quorumSourceIds: quorum.upSourceIds,
      updatedAt: now,
    })
    .where(eq(statusMonitorState.componentId, componentId))

  // Components come last in the lock order. The first Up arms the First Up
  // guard; later ones keep the stamp.
  if (monitor.firstUpAt === null) {
    await tx
      .update(statusComponents)
      .set({ firstUpAt: now })
      .where(and(eq(statusComponents.id, componentId), isNull(statusComponents.firstUpAt)))
  }

  await emit(tx, statusMonitorUp, {
    payload: {
      componentId,
      componentName: monitor.name,
      previousState,
      downtimeId: closed?.id ?? null,
      startedAt: closed?.startedAt.toISOString() ?? null,
      endedAt: now.toISOString(),
    },
    actor: { type: 'system' },
    entityId: componentId,
    context: { source: 'monitor' },
  })
  return closed?.id ?? null
}
