/**
 * Posting a monitor's Not posted incident. What a person decides before it
 * posts (Snooze, Not an outage, the draft) is in status.monitor-decisions.ts.
 * A downtime in a group's shared incident posts with its group
 * (status.monitor-group-post.ts).
 *
 * A Not posted incident lives only on its downtime row (`draft_title`,
 * `draft_body`). Post creates the `status_incidents` row in its own
 * transaction, claimed (`notified_at` stamped) like `createIncident`, so the
 * notify sweep, RSS, the summary and public history never see a draft.
 *
 * Ways it posts:
 * - **Post** (a person, one click): skips the unattended post guard, but
 *   still only from Not posted, so it posts once.
 * - **Post as past incident** (a person): a Not posted incident that already
 *   recovered, as a resolved incident, the email optional.
 * - **Unattended**: the escalation sweep (status.monitor-escalation.ts), for
 *   Confirm first at `post_at`, Post automatically, and a reopen, each
 *   through the unattended post guard.
 *
 * A Down within `REOPEN_WINDOW_MS` (status.monitor-downtime.ts) of its
 * incident resolving on its own reopens that incident ("The issue has
 * returned") instead of opening another.
 *
 * Lock order, the same as every monitor path: `status_monitor_state`, then
 * the downtime row, then the incident row, then services in id order
 * (status.monitor-locks.ts). Every write runs in `retryOnDeadlock`. No call
 * here touches the global `db` inside a transaction.
 */
import { postBody, postTitle, publicNameOf } from './status.monitor-draft'
import type { PrincipalId, StatusIncidentId, StatusMonitorDowntimeId } from '@quackback/ids'
import {
  and,
  eq,
  isNull,
  statusComponents,
  statusIncidents,
  statusMonitorDowntimes,
  type Transaction,
} from '@/lib/server/db'
import { emit } from '@/lib/server/events/emit'
import { buildEventActor } from '@/lib/server/events/dispatch'
import { statusMonitorPosted } from '@/lib/server/events/catalogue'
import { isPending, isRecoveredUnposted } from './status.monitor-group'
import { postGroupDraft, publishGroupDraft } from './status.monitor-group-post'
import {
  refusals,
  refuseGroupMember,
  refuseUnlessNotPosted,
  withLockedDowntime,
  type ComponentRow,
  type DowntimePostResult,
  type DowntimeRow,
} from './status.monitor-locks'
import { recompute } from './status.recompute'
import { applyIncidentUpdate, insertMonitorIncident } from './status.service'
import { monitorPublicWords } from './status.monitor-words'

const MINUTE_MS = 60_000

// ============================================================================
// Posting
// ============================================================================

interface PublishArgs {
  downtime: DowntimeRow
  monitor: ComponentRow
  /** The person who posted; null for an unattended post. */
  postedBy: PrincipalId | null
  notifySubscribers: boolean
  /** Posted after it recovered, as a resolved incident. */
  past?: boolean
  now: Date
}

/**
 * Post a locked Not posted downtime: reopen the incident it continues, or
 * insert its incident; for an ongoing outage, show the monitor Down on the
 * page; and mark the downtime posted. Runs with the monitor's state and
 * downtime rows locked; takes the incident row, then the service.
 */
export async function publishDowntime(
  tx: Transaction,
  args: PublishArgs
): Promise<{ incidentId: StatusIncidentId; reopened: boolean; emailed: boolean }> {
  const { downtime, monitor, postedBy, now } = args
  const componentId = monitor.id
  let incidentId: StatusIncidentId | null = null
  let reopened = false
  let emailed = args.notifySubscribers
  // What it posts is the workspace's content: in its main language.
  const words = await monitorPublicWords(tx)

  if (!args.past && downtime.reopenIncidentId) {
    // Reopened only while it is still the resolved incident the Down
    // continues: one deleted or reopened by a person since gets a new one.
    const [previous] = await tx
      .select({
        id: statusIncidents.id,
        status: statusIncidents.status,
        notifySubscribers: statusIncidents.notifySubscribers,
        autoResolve: statusIncidents.autoResolve,
      })
      .from(statusIncidents)
      .where(
        and(eq(statusIncidents.id, downtime.reopenIncidentId), isNull(statusIncidents.deletedAt))
      )
      .for('no key update')
    // Only while it resolved on its own: one a person updated or edited since
    // is theirs, and the Down gets an incident of its own.
    if (previous?.status === 'resolved' && previous.autoResolve) {
      // Unattended, "The issue has returned" is emailed only to subscribers
      // who heard about the incident in the first place.
      if (postedBy === null) emailed &&= previous.notifySubscribers
      await applyIncidentUpdate(
        tx,
        previous.id,
        { status: 'investigating', body: words.returned(), notifySubscribers: emailed },
        { principalId: postedBy },
        postedBy
          ? buildEventActor({ principalId: postedBy })
          : { type: 'service', displayName: 'monitor' }
      )
      incidentId = previous.id
      reopened = true
    }
  }

  if (!incidentId) {
    const created = await insertMonitorIncident(tx, {
      components: [{ componentId, componentStatus: monitor.downStatus }],
      title: postTitle(downtime.draftTitle, monitor, words),
      body: args.past
        ? words.wasUnavailable(
            publicNameOf(monitor),
            minutesBetween(downtime.startedAt, downtime.endedAt ?? now)
          )
        : postBody(downtime.draftBody, monitor, words),
      startedAt: downtime.startedAt,
      createdBy: postedBy,
      notifySubscribers: emailed,
      // An unattended post resolves itself on recovery; a person's is theirs.
      autoResolve: postedBy === null,
      ...(args.past ? { resolvedAt: downtime.endedAt ?? now } : {}),
    })
    incidentId = created.id
  }

  // What the check published moves to Down only now (Confirm first holds it
  // back until Post). A past incident is over, so the page stays as it is.
  if (!args.past) {
    await tx
      .update(statusComponents)
      .set({ publishedCheckState: 'down' })
      .where(eq(statusComponents.id, componentId))
    await recompute(componentId, tx, { source: 'monitor', incidentId })
  }

  // Compare-and-set from Not posted. The caller decided under the row lock,
  // so this always matches; if it ever does not, the whole post rolls back.
  const [marked] = await tx
    .update(statusMonitorDowntimes)
    .set({
      state: 'posted',
      incidentId,
      postedAt: now,
      postedBy,
      autoEmailed: postedBy === null && emailed,
      postBlockedReason: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(statusMonitorDowntimes.id, downtime.id),
        eq(statusMonitorDowntimes.state, 'not_posted')
      )
    )
    .returning({ id: statusMonitorDowntimes.id })
  if (!marked) throw new Error(`Downtime ${downtime.id} is no longer Not posted`)
  return { incidentId, reopened, emailed }
}

/** Whole minutes from `startedAt` to `endedAt`, at least 1. */
function minutesBetween(startedAt: Date, endedAt: Date): number {
  return Math.max(1, Math.round((endedAt.getTime() - startedAt.getTime()) / MINUTE_MS))
}

/**
 * Post: a person publishes a monitor's ongoing Not posted incident now, in one
 * click, with no unattended post guard. Only from Not posted, so a second
 * click, or a click racing the sweep, posts nothing more.
 */
export async function postDowntime(
  id: StatusMonitorDowntimeId,
  principalId: PrincipalId,
  options: { notifySubscribers?: boolean } = {}
): Promise<DowntimePostResult> {
  return withLockedDowntime(
    id,
    async (tx, downtime, monitor) => {
      const refused = refuseUnlessNotPosted(downtime)
      if (refused) return refused
      if (downtime.endedAt) return refusals.recovered()
      if (!monitor) return refusals.notFound()
      if (monitor.visibility === 'hidden') return refusals.hidden()
      const { incidentId, emailed } = await publishDowntime(tx, {
        downtime,
        monitor,
        postedBy: principalId,
        notifySubscribers: options.notifySubscribers ?? true,
        now: new Date(),
      })
      await emitPosted(tx, { downtime, monitor, incidentId, principalId, emailed, past: false })
      return { ok: true, incidentId, emailed }
    },
    async (tx, draft, members, target) => {
      const refused = refuseGroupMember(target)
      if (refused) return refused
      if (target.downtime.endedAt) return refusals.recovered()
      // Every monitor of the group still down, and those that recovered.
      const { incidentId, emailed } = await postGroupDraft(tx, {
        draft,
        down: members.filter(isPending),
        recovered: members.filter(isRecoveredUnposted),
        stillPending: false,
        postedBy: principalId,
        notifySubscribers: options.notifySubscribers ?? true,
        now: new Date(),
      })
      await emitPosted(tx, {
        downtime: target.downtime,
        monitor: target.monitor,
        incidentId,
        principalId,
        emailed,
        past: false,
      })
      return { ok: true, incidentId, emailed }
    }
  )
}

/**
 * Post as past incident: a Not posted incident that already recovered, as a
 * resolved incident dated from when it went Down to when it came back. The
 * email is off unless asked for. One dismissed as Not an outage is refused
 * until the dismissal is undone.
 */
export async function postDowntimeAsPastIncident(
  id: StatusMonitorDowntimeId,
  principalId: PrincipalId,
  options: { notifySubscribers?: boolean } = {}
): Promise<DowntimePostResult> {
  return withLockedDowntime(
    id,
    async (tx, downtime, monitor) => {
      const refused = refuseUnlessNotPosted(downtime)
      if (refused) return refused
      if (!downtime.endedAt) return refusals.notRecovered()
      if (!monitor) return refusals.notFound()
      if (monitor.visibility === 'hidden') return refusals.hidden()
      const { incidentId, emailed } = await publishDowntime(tx, {
        downtime,
        monitor,
        postedBy: principalId,
        notifySubscribers: options.notifySubscribers ?? false,
        past: true,
        now: new Date(),
      })
      await emitPosted(tx, { downtime, monitor, incidentId, principalId, emailed, past: true })
      return { ok: true, incidentId, emailed }
    },
    async (tx, draft, members, target) => {
      const refused = refuseGroupMember(target)
      if (refused) return refused
      // Over only once every monitor of the group recovered.
      if (members.some(isPending)) return refusals.notRecovered()
      if (draft.incidentId) return refusals.alreadyPosted(null)
      const recovered = members.filter(isRecoveredUnposted)
      if (!recovered.some((m) => m.downtime.id === target.downtime.id)) {
        return refusals.notFound()
      }
      const { incidentId, emailed } = await publishGroupDraft(tx, {
        draft,
        down: [],
        recovered,
        stillPending: false,
        postedBy: principalId,
        notifySubscribers: options.notifySubscribers ?? false,
        past: true,
        now: new Date(),
      })
      await emitPosted(tx, {
        downtime: target.downtime,
        monitor: target.monitor,
        incidentId,
        principalId,
        emailed,
        past: true,
      })
      return { ok: true, incidentId, emailed }
    }
  )
}

async function emitPosted(
  tx: Transaction,
  args: {
    downtime: DowntimeRow
    monitor: ComponentRow
    incidentId: StatusIncidentId
    principalId: PrincipalId
    emailed: boolean
    past: boolean
  }
) {
  await emit(tx, statusMonitorPosted, {
    payload: {
      componentId: args.monitor.id,
      componentName: args.monitor.name,
      downtimeId: args.downtime.id,
      incidentId: args.incidentId,
      postedBy: args.principalId,
      pastIncident: args.past,
      emailed: args.emailed,
    },
    actor: { type: 'user', id: args.principalId },
    entityId: args.monitor.id,
    context: { source: 'monitor' },
  })
}

export { postBody, postTitle }
// What a person decides before Post, and the result types, live in their
// own modules; callers import them from here as well.
export {
  dismissDowntime,
  snoozeDowntime,
  undoDismissDowntime,
  updateDowntimeDraft,
} from './status.monitor-decisions'
export {
  type BlockedRefusal,
  type ComponentRow,
  type DowntimeActionResult,
  type DowntimePostResult,
  type DowntimeRefusal,
  type DowntimeRow,
  type GuardedPostResult,
} from './status.monitor-locks'
