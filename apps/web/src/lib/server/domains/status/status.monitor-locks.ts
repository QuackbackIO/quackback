/**
 * What every person's action on a monitor's Not posted incident shares: the
 * refusals it returns as values, and the locks it runs under. A downtime of
 * its own locks the monitor's state row, then the downtime row; one in a
 * group's shared incident locks the whole draft (`withLockedDraft`), so what
 * a person does to one monitor of the group they do to the incident.
 *
 * Lock order, the same as every monitor path: the monitors' state rows (in
 * id order), then their downtime rows, then the group draft, then the
 * incident row, then services in id order.
 */
import type {
  StatusComponentId,
  StatusGroupDraftId,
  StatusIncidentId,
  StatusMonitorDowntimeId,
} from '@quackback/ids'
import {
  and,
  asc,
  db,
  eq,
  statusComponents,
  statusGroupDrafts,
  statusMonitorDowntimes,
  type StatusPostBlockedReason,
  type Transaction,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { retryOnDeadlock } from '@/lib/server/utils'
import { lockMonitorState } from './status.monitor'
import { draftMembers, type GroupDraftRow, type GroupMember } from './status.monitor-group'

export type DowntimeRow = typeof statusMonitorDowntimes.$inferSelect
export type ComponentRow = typeof statusComponents.$inferSelect

// ============================================================================
// Results
// ============================================================================

/**
 * Why a person's action on a Not posted incident was refused. Returned as a
 * value, with the time it posted for `ALREADY_POSTED`, so a caller can say
 * "Already posted at 09:51" in the viewer's own time.
 */
export type DowntimeRefusal =
  | { ok: false; code: 'NOT_FOUND'; message: string }
  | { ok: false; code: 'ALREADY_POSTED'; postedAt: Date | null; message: string }
  | { ok: false; code: 'DISMISSED'; message: string }
  | { ok: false; code: 'RECOVERED'; message: string }
  | { ok: false; code: 'NOT_RECOVERED'; message: string }
  | { ok: false; code: 'NOT_DISMISSED'; message: string }
  | { ok: false; code: 'HIDDEN'; message: string }
  | { ok: false; code: 'INVALID_TIME'; message: string }
  /** Snooze on one that does not post by itself: there is no posting time to move. */
  | { ok: false; code: 'HELD'; reason: StatusPostBlockedReason; message: string }

/**
 * A post asked for with no person looking (status.monitor-requested-post.ts)
 * that the unattended post guard held back.
 */
export interface BlockedRefusal {
  ok: false
  code: 'BLOCKED'
  /** Why the guard held it, or `scheduled`: it waits for its posting time. */
  reason: StatusPostBlockedReason | 'scheduled'
  /** When it posts with no person if the guard then passes; null when it waits for a person. */
  postAt: Date | null
  message: string
}

export type DowntimePostResult =
  { ok: true; incidentId: StatusIncidentId; emailed: boolean } | DowntimeRefusal
export type DowntimeActionResult = { ok: true } | DowntimeRefusal
export type GuardedPostResult = DowntimePostResult | BlockedRefusal

export const refusals = {
  notFound: (): DowntimeRefusal => ({
    ok: false,
    code: 'NOT_FOUND',
    message: 'This incident no longer exists.',
  }),
  alreadyPosted: (postedAt: Date | null): DowntimeRefusal => ({
    ok: false,
    code: 'ALREADY_POSTED',
    postedAt,
    message: 'This incident was already posted.',
  }),
  dismissed: (): DowntimeRefusal => ({
    ok: false,
    code: 'DISMISSED',
    message: 'This incident was marked Not an outage. Undo that first.',
  }),
  recovered: (): DowntimeRefusal => ({
    ok: false,
    code: 'RECOVERED',
    message: 'The monitor is up again. Post it as a past incident instead.',
  }),
  notRecovered: (): DowntimeRefusal => ({
    ok: false,
    code: 'NOT_RECOVERED',
    message: 'The monitor is still down. Post it instead.',
  }),
  notDismissed: (): DowntimeRefusal => ({
    ok: false,
    code: 'NOT_DISMISSED',
    message: 'This incident is not marked Not an outage.',
  }),
  hidden: (): DowntimeRefusal => ({
    ok: false,
    code: 'HIDDEN',
    message: 'This monitor is hidden, so it has no status page line to post on.',
  }),
  invalidTime: (): DowntimeRefusal => ({
    ok: false,
    code: 'INVALID_TIME',
    message: 'Choose a time later today or in the next 7 days.',
  }),
  held: (reason: StatusPostBlockedReason): DowntimeRefusal => ({
    ok: false,
    code: 'HELD',
    reason,
    message:
      'This incident does not post by itself, so there is nothing to snooze. Post it, or mark it Not an outage.',
  }),
  blocked: (reason: BlockedRefusal['reason'], postAt: Date | null): BlockedRefusal => ({
    ok: false,
    code: 'BLOCKED',
    reason,
    postAt,
    message: BLOCKED_MESSAGES[reason],
  }),
}

/**
 * What a BLOCKED refusal says. A post asked for with no person brings the
 * posting time forward, so one held for a reason that can clear is tried
 * again each minute and posts by itself once the guard passes.
 */
const RETRIED = ' It is tried again each minute and posts by itself once the checks pass.'
const FOR_A_PERSON = ' It does not post by itself; a person can post it from the admin.'
const BLOCKED_MESSAGES: Record<StatusPostBlockedReason | 'scheduled', string> = {
  scheduled:
    "Not posted yet: a person's Snooze or the minimum hold runs until its posting time. It then posts by itself if the monitor is still down and the checks pass.",
  paused: 'Not posted: the monitor is paused.' + FOR_A_PERSON,
  deleted: 'Not posted: the monitor was deleted.',
  not_monitored: 'Not posted: the monitor has no automatic check.' + FOR_A_PERSON,
  config_changed: 'Not posted: what the monitor checks changed since it went down.' + FOR_A_PERSON,
  hidden: 'Not posted: the monitor is hidden from the status page.',
  maintenance: 'Not posted: maintenance on the monitor is running.' + RETRIED,
  never_up:
    'Not posted: the monitor has not been up once since it was set up or its check changed, so the check itself may be wrong.' +
    FOR_A_PERSON,
  source_unavailable:
    'Not posted: a location that confirmed the outage cannot be trusted right now.' + RETRIED,
  check_passed: 'Not posted: a fresh check passed, so the monitor may be up again.' + RETRIED,
  not_checked: 'Not posted: the fresh check could not run or is still owed.' + RETRIED,
  not_verifiable: 'Not posted: this kind of monitor has no fresh check.' + FOR_A_PERSON,
  alert_stale: 'Not posted: the last down alert is too old to trust.' + RETRIED,
}

// ============================================================================
// Locks and reads
// ============================================================================

/** The monitor a downtime belongs to, and its group draft, read before any lock. */
async function downtimeRefs(id: StatusMonitorDowntimeId) {
  const [row] = await db
    .select({
      componentId: statusMonitorDowntimes.componentId,
      groupDraftId: statusMonitorDowntimes.groupDraftId,
    })
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.id, id))
  return row ?? null
}

/** A group draft's monitors changed between the unlocked read and the locks: start again. */
class MembershipChanged extends Error {
  constructor() {
    super('The group draft gained or lost a monitor; retrying')
  }
}

/**
 * Run `fn` with a group draft and its monitors locked: every monitor's state
 * row in id order, then their downtime rows, then the draft. The monitors
 * are read before the locks; a Down that attached in between is seen under
 * the draft lock, and the whole transaction starts again with it.
 */
export async function withLockedDraft<T>(
  draftId: StatusGroupDraftId,
  fn: (tx: Transaction, draft: GroupDraftRow, members: GroupMember[]) => Promise<T>
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const seen = await db
      .select({ componentId: statusMonitorDowntimes.componentId })
      .from(statusMonitorDowntimes)
      .where(eq(statusMonitorDowntimes.groupDraftId, draftId))
    const componentIds = [...new Set(seen.map((r) => r.componentId))].sort()
    try {
      return await retryOnDeadlock(() =>
        db.transaction(async (tx) => {
          for (const componentId of componentIds) await lockMonitorState(tx, componentId)
          await tx
            .select({ id: statusMonitorDowntimes.id })
            .from(statusMonitorDowntimes)
            .where(eq(statusMonitorDowntimes.groupDraftId, draftId))
            .orderBy(asc(statusMonitorDowntimes.id))
            .for('update')
          const [draft] = await tx
            .select()
            .from(statusGroupDrafts)
            .where(eq(statusGroupDrafts.id, draftId))
            .for('update')
          const members = await draftMembers(tx, draftId)
          if (!draft || members.some((m) => !componentIds.includes(m.downtime.componentId))) {
            throw new MembershipChanged()
          }
          return fn(tx, draft, members)
        })
      )
    } catch (err) {
      if (!(err instanceof MembershipChanged) || attempt >= 3) throw err
    }
  }
}

/**
 * Lock a downtime row, after its monitor's state row. Null when it is gone
 * or belongs to another monitor than the one locked.
 */
export async function lockDowntime(
  tx: Transaction,
  id: StatusMonitorDowntimeId,
  componentId: StatusComponentId
): Promise<DowntimeRow | null> {
  const [row] = await tx
    .select()
    .from(statusMonitorDowntimes)
    .where(
      and(eq(statusMonitorDowntimes.id, id), eq(statusMonitorDowntimes.componentId, componentId))
    )
    .for('update')
  return row ?? null
}

/** The monitor as the team sees it (deleted ones read as gone). Not locked: components come last. */
export async function readMonitor(tx: Transaction, componentId: StatusComponentId) {
  const [row] = await tx
    .select()
    .from(statusComponents)
    .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
  return row ?? null
}

/**
 * Run `fn` with the monitor's state row and then the downtime row locked, or,
 * for a downtime in a group draft, `group` with the whole draft locked
 * (`withLockedDraft`): what a person does to one monitor of a group's shared
 * incident, they do to the incident. Refuses with NOT_FOUND when it is gone.
 */
export async function withLockedDowntime<T>(
  id: StatusMonitorDowntimeId,
  fn: (
    tx: Transaction,
    downtime: DowntimeRow,
    monitor: ComponentRow | null
  ) => Promise<T | DowntimeRefusal>,
  group: (
    tx: Transaction,
    draft: GroupDraftRow,
    members: GroupMember[],
    target: GroupMember
  ) => Promise<T | DowntimeRefusal>
): Promise<T | DowntimeRefusal> {
  for (let attempt = 1; ; attempt++) {
    const refs = await downtimeRefs(id)
    if (!refs) return refusals.notFound()
    const { componentId, groupDraftId } = refs
    if (!groupDraftId) {
      return retryOnDeadlock(() =>
        db.transaction(async (tx) => {
          await lockMonitorState(tx, componentId)
          const downtime = await lockDowntime(tx, id, componentId)
          if (!downtime) return refusals.notFound()
          return fn(tx, downtime, await readMonitor(tx, componentId))
        })
      )
    }
    try {
      return await withLockedDraft(groupDraftId, async (tx, draft, members) => {
        const target = members.find((m) => m.downtime.id === id)
        // Moved to another of the group's drafts meanwhile.
        if (!target) throw new MembershipChanged()
        return group(tx, draft, members, target)
      })
    } catch (err) {
      if (!(err instanceof MembershipChanged) || attempt >= 3) throw err
    }
  }
}

export function refuseUnlessNotPosted(downtime: DowntimeRow): DowntimeRefusal | null {
  if (downtime.state === 'posted') return refusals.alreadyPosted(downtime.postedAt)
  if (downtime.state === 'dismissed') return refusals.dismissed()
  return null
}

/** A person may act on one monitor of a group's shared incident: still Not posted, on the page. */
export function refuseGroupMember(target: GroupMember): DowntimeRefusal | null {
  const refused = refuseUnlessNotPosted(target.downtime)
  if (refused) return refused
  if (target.monitor.deletedAt) return refusals.notFound()
  if (target.monitor.visibility === 'hidden') return refusals.hidden()
  return null
}
