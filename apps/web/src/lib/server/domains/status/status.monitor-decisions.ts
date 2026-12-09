/**
 * What a person decides about a monitor's Not posted incident before it
 * posts: Snooze until a time, Not an outage and its undo, and the draft's
 * words. For a downtime in a group's shared incident each applies to the
 * whole group: the draft holds the decision.
 */
import type { PrincipalId, StatusMonitorDowntimeId } from '@quackback/ids'
import {
  eq,
  inArray,
  statusGroupDrafts,
  statusMonitorDowntimes,
  type StatusPostBlockedReason,
  type Transaction,
} from '@/lib/server/db'
import { canSnoozeHold } from '@/lib/shared/status-monitor-alert'
import { guardMonitor } from './status.monitor-autopost'
import { MIN_HOLD_MS } from './status.monitor-timing'
import { settleDraftOnAttach } from './status.monitor-group'
import { moveToNewDraft } from './status.monitor-group-post'
import {
  refusals,
  refuseUnlessNotPosted,
  withLockedDowntime,
  type ComponentRow,
  type DowntimeActionResult,
} from './status.monitor-locks'

const MINUTE_MS = 60_000
/** The furthest ahead a Snooze may move the post. */
export const MAX_SNOOZE_MS = 7 * 24 * 60 * MINUTE_MS

/**
 * Why a Not posted incident waits for a person, so Snooze has no posting time
 * to move: its hold is one that does not clear by itself (`canSnoozeHold`),
 * or every monitor still waiting in it can never pass the unattended post
 * guard while it stays down (never Up, or no fresh check), which the sweep
 * only stamps once its first hold ends. Null when it may still post by itself.
 */
function heldForAPerson(
  hold: StatusPostBlockedReason | null,
  waiting: readonly ComponentRow[]
): StatusPostBlockedReason | null {
  if (!canSnoozeHold(hold)) return hold
  const lasting = waiting.map((monitor): StatusPostBlockedReason | null => {
    const guarded = guardMonitor(monitor)
    if (!guarded.verifiable) return 'not_verifiable'
    return guarded.firstUpAt ? null : 'never_up'
  })
  if (lasting.length === 0 || lasting.some((reason) => reason === null)) return null
  return lasting[0]
}

/**
 * Snooze until a time: the Not posted incident posts then if the monitor is
 * still Down (and the guard passes), and who snoozed it until when stays on
 * the row for History (no one, for a workflow's Snooze step). Refused once
 * posted, dismissed or recovered, and for one that does not post by itself
 * (`heldForAPerson`), whose hold it would otherwise hide until the guard
 * stamped it again.
 */
export async function snoozeDowntime(
  id: StatusMonitorDowntimeId,
  principalId: PrincipalId | null,
  until: Date
): Promise<DowntimeActionResult> {
  const now = new Date()
  if (
    Number.isNaN(until.getTime()) ||
    until.getTime() <= now.getTime() ||
    until.getTime() > now.getTime() + MAX_SNOOZE_MS
  ) {
    return refusals.invalidTime()
  }
  return withLockedDowntime(
    id,
    async (tx, downtime, monitor) => {
      const refused = refuseUnlessNotPosted(downtime)
      if (refused) return refused
      if (downtime.endedAt) return refusals.recovered()
      if (monitor?.visibility === 'hidden') return refusals.hidden()
      const held = heldForAPerson(downtime.postBlockedReason, monitor ? [monitor] : [])
      if (held) return refusals.held(held)
      await tx
        .update(statusMonitorDowntimes)
        .set({
          postAt: until,
          snoozedUntil: until,
          snoozedBy: principalId,
          postBlockedReason: null,
          updatedAt: now,
        })
        .where(eq(statusMonitorDowntimes.id, downtime.id))
      return { ok: true as const }
    },
    // The whole group's incident waits.
    async (tx, draft, members, target) => {
      const refused = refuseUnlessNotPosted(target.downtime)
      if (refused) return refused
      if (target.downtime.endedAt) return refusals.recovered()
      const waiting = members
        .filter((m) => m.downtime.state === 'not_posted' && !m.downtime.endedAt)
        .map((m) => m.monitor)
      const held = heldForAPerson(draft.postBlockedReason, waiting)
      if (held) return refusals.held(held)
      await tx
        .update(statusGroupDrafts)
        .set({
          postAt: until,
          snoozedUntil: until,
          snoozedBy: principalId,
          postBlockedReason: null,
          updatedAt: now,
        })
        .where(eq(statusGroupDrafts.id, draft.id))
      return { ok: true as const }
    }
  )
}

/**
 * Not an outage: dismiss a Not posted incident, ongoing or recovered. It never
 * posts and can't be posted as a past incident. Refused once posted;
 * dismissing twice is a no-op.
 */
export async function dismissDowntime(
  id: StatusMonitorDowntimeId,
  principalId: PrincipalId
): Promise<DowntimeActionResult> {
  const dismiss = async (tx: Transaction, ids: StatusMonitorDowntimeId[], now: Date) => {
    await tx
      .update(statusMonitorDowntimes)
      .set({
        state: 'dismissed',
        dismissedBy: principalId,
        dismissedAt: now,
        postBlockedReason: null,
        updatedAt: now,
      })
      .where(inArray(statusMonitorDowntimes.id, ids))
  }
  return withLockedDowntime(
    id,
    async (tx, downtime) => {
      if (downtime.state === 'posted') return refusals.alreadyPosted(downtime.postedAt)
      if (downtime.state === 'dismissed') return { ok: true as const }
      await dismiss(tx, [downtime.id], new Date())
      return { ok: true as const }
    },
    // Every Not posted monitor of the group's incident is not an outage.
    async (tx, draft, members, target) => {
      if (target.downtime.state === 'posted') {
        return refusals.alreadyPosted(target.downtime.postedAt)
      }
      if (target.downtime.state === 'dismissed') return { ok: true as const }
      const now = new Date()
      await dismiss(
        tx,
        members.filter((m) => m.downtime.state === 'not_posted').map((m) => m.downtime.id),
        now
      )
      // Nothing left to post: the group's next Down opens a new draft.
      await tx
        .update(statusGroupDrafts)
        .set({
          postBlockedReason: null,
          ...(draft.incidentId ? { postAt: null } : { closedAt: now }),
          updatedAt: now,
        })
        .where(eq(statusGroupDrafts.id, draft.id))
      return { ok: true as const }
    }
  )
}

/**
 * Edit a Not posted incident's draft title and message. Editing is not acting:
 * the post time stays where it is. Refused once posted or dismissed.
 */
export async function updateDowntimeDraft(
  id: StatusMonitorDowntimeId,
  draft: { title: string; body: string }
): Promise<DowntimeActionResult> {
  const words = {
    draftTitle: draft.title.trim(),
    draftBody: draft.body.trim(),
    updatedAt: new Date(),
  }
  return withLockedDowntime(
    id,
    async (tx, downtime) => {
      const refused = refuseUnlessNotPosted(downtime)
      if (refused) return refused
      await tx
        .update(statusMonitorDowntimes)
        .set(words)
        .where(eq(statusMonitorDowntimes.id, downtime.id))
      return { ok: true as const }
    },
    async (tx, groupDraft, _members, target) => {
      const refused = refuseUnlessNotPosted(target.downtime)
      if (refused) return refused
      await tx.update(statusGroupDrafts).set(words).where(eq(statusGroupDrafts.id, groupDraft.id))
      return { ok: true as const }
    }
  )
}

/**
 * Undo Not an outage. An ongoing one is Not posted again with a fresh
 * minimum hold, so undoing a dismissal never posts it on the next tick.
 */
export async function undoDismissDowntime(
  id: StatusMonitorDowntimeId
): Promise<DowntimeActionResult> {
  return withLockedDowntime(
    id,
    async (tx, downtime) => {
      if (downtime.state === 'posted') return refusals.alreadyPosted(downtime.postedAt)
      if (downtime.state !== 'dismissed') return refusals.notDismissed()
      const now = new Date()
      const hold = now.getTime() + MIN_HOLD_MS
      await tx
        .update(statusMonitorDowntimes)
        .set({
          state: 'not_posted',
          dismissedBy: null,
          dismissedAt: null,
          ...(downtime.endedAt
            ? {}
            : {
                postAt: new Date(Math.max(downtime.postAt?.getTime() ?? hold, hold)),
                holdUntil: new Date(hold),
                postBlockedReason: null,
              }),
          updatedAt: now,
        })
        .where(eq(statusMonitorDowntimes.id, downtime.id))
      return { ok: true as const }
    },
    // The group's dismissed monitors are Not posted again, in the group's
    // live draft (this one, or the one its next Down opened), which waits at
    // least the minimum hold.
    async (tx, draft, members, target) => {
      if (target.downtime.state === 'posted') {
        return refusals.alreadyPosted(target.downtime.postedAt)
      }
      if (target.downtime.state !== 'dismissed') return refusals.notDismissed()
      const now = new Date()
      const undone = members.filter((m) => m.downtime.state === 'dismissed')
      await tx
        .update(statusMonitorDowntimes)
        .set({ state: 'not_posted', dismissedBy: null, dismissedAt: null, updatedAt: now })
        .where(
          inArray(
            statusMonitorDowntimes.id,
            undone.map((m) => m.downtime.id)
          )
        )
      const live = draft.closedAt === null ? draft : await moveToNewDraft(tx, draft, undone, now)
      if (live.id === draft.id) await settleDraftOnAttach(tx, draft, now)
      const [settled] = await tx
        .select({ postAt: statusGroupDrafts.postAt })
        .from(statusGroupDrafts)
        .where(eq(statusGroupDrafts.id, live.id))
      const hold = now.getTime() + MIN_HOLD_MS
      await tx
        .update(statusGroupDrafts)
        .set({
          postAt: new Date(Math.max(settled?.postAt?.getTime() ?? hold, hold)),
          holdUntil: new Date(hold),
        })
        .where(eq(statusGroupDrafts.id, live.id))
      return { ok: true as const }
    }
  )
}
