/**
 * Whether a Not posted incident can still post by itself, judged from the
 * monitors waiting in it rather than only from the hold the sweep stamps at
 * its deadline. A monitor with no automatic check, one with no fresh check,
 * or one never Up since it was set up fails the unattended post guard for as
 * long as the downtime stays open, so from the moment it goes Down it waits
 * for a person: Snooze has no posting time to move, and no screen says when
 * it posts.
 */
import type { StatusGroupDraftId } from '@quackback/ids'
import type { StatusPostBlockedReason, Transaction } from '@/lib/server/db'
import { canSnoozeHold } from '@/lib/shared/status-monitor-alert'
import { hasFreshCheck } from './status.monitor-autopost'
import { draftMembers, isPending } from './status.monitor-group'
import type { ComponentRow } from './status.monitor-locks'

/** What the lasting holds are judged from. */
export interface MonitorFacts {
  checkType: string
  firstUpAt: Date | null
}

/**
 * The hold the guard gives this monitor's Down whenever it is judged, in the
 * guard's own order, or null when it may pass.
 */
export function lastingHoldOf(monitor: MonitorFacts): StatusPostBlockedReason | null {
  if (monitor.checkType === 'manual') return 'not_monitored'
  if (!hasFreshCheck(monitor.checkType)) return 'not_verifiable'
  return monitor.firstUpAt ? null : 'never_up'
}

/**
 * Why a Not posted incident waits for a person, or null when it may still
 * post by itself: the hold stamped on it when that one does not clear by
 * itself, else the lasting hold of every monitor still waiting in it (the
 * first one's reason). One monitor that may pass keeps the whole incident
 * able to post.
 */
export function heldForAPerson(
  stored: StatusPostBlockedReason | null,
  waiting: readonly MonitorFacts[]
): StatusPostBlockedReason | null {
  if (!canSnoozeHold(stored)) return stored
  if (waiting.length === 0) return null
  const holds = waiting.map(lastingHoldOf)
  return holds.every((hold) => hold !== null) ? holds[0] : null
}

/**
 * The hold the team is shown for a Not posted incident: the one it waits for
 * a person with (`heldForAPerson`, so the screens offer Snooze exactly when
 * it is accepted), else the stamped one. No screen promises a post that will
 * not happen.
 */
export function shownHold(
  stored: StatusPostBlockedReason | null,
  waiting: readonly MonitorFacts[]
): StatusPostBlockedReason | null {
  return heldForAPerson(stored, waiting) ?? stored
}

/** The monitors still waiting in a group's shared incident: what a Post would publish. */
export async function draftWaitingMonitors(
  reader: Pick<Transaction, 'select'>,
  draftId: StatusGroupDraftId
): Promise<ComponentRow[]> {
  return (await draftMembers(reader, draftId)).filter(isPending).map((m) => m.monitor)
}

/** `draftWaitingMonitors` for each of these drafts, by draft. */
export async function draftsWaitingMonitors(
  reader: Pick<Transaction, 'select'>,
  draftIds: Iterable<StatusGroupDraftId>
): Promise<Map<string, ComponentRow[]>> {
  return new Map(
    await Promise.all(
      [...new Set(draftIds)].map(
        async (id) => [id as string, await draftWaitingMonitors(reader, id)] as const
      )
    )
  )
}
