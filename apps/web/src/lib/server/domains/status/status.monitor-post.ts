/**
 * Posting a monitor's Not posted incident, and everything a person does to
 * one before it posts.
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
 * the downtime row, then the incident row, then services in id order. Every
 * write runs in `retryOnDeadlock`. No call here touches the global `db`
 * inside a transaction.
 */
import { postBody, postTitle, publicNameOf } from './status.monitor-draft'
import type {
  PrincipalId,
  StatusComponentId,
  StatusIncidentId,
  StatusMonitorDowntimeId,
} from '@quackback/ids'
import {
  and,
  db,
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
import { componentReadFilter } from '@/lib/server/policy/status'
import { retryOnDeadlock } from '@/lib/server/utils'
import { MIN_HOLD_MS } from './status.monitor-downtime'
import { lockMonitorState } from './status.monitor'
import { recompute } from './status.recompute'
import { applyIncidentUpdate, insertMonitorIncident } from './status.service'
import { monitorPublicWords } from './status.monitor-words'

const MINUTE_MS = 60_000
/** The furthest ahead a Snooze may move the post. */
export const MAX_SNOOZE_MS = 7 * 24 * 60 * MINUTE_MS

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

export type DowntimePostResult =
  { ok: true; incidentId: StatusIncidentId; emailed: boolean } | DowntimeRefusal
export type DowntimeActionResult = { ok: true } | DowntimeRefusal

const refusals = {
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
}

// ============================================================================
// Locks and reads
// ============================================================================

/** The monitor a downtime belongs to, read before any lock. */
async function downtimeComponentId(id: StatusMonitorDowntimeId): Promise<StatusComponentId | null> {
  const [row] = await db
    .select({ componentId: statusMonitorDowntimes.componentId })
    .from(statusMonitorDowntimes)
    .where(eq(statusMonitorDowntimes.id, id))
  return row?.componentId ?? null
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
 * Run `fn` with the monitor's state row and then the downtime row locked.
 * Refuses with NOT_FOUND when either is gone.
 */
async function withLockedDowntime<T>(
  id: StatusMonitorDowntimeId,
  fn: (
    tx: Transaction,
    downtime: DowntimeRow,
    monitor: ComponentRow | null
  ) => Promise<T | DowntimeRefusal>
): Promise<T | DowntimeRefusal> {
  const componentId = await downtimeComponentId(id)
  if (!componentId) return refusals.notFound()
  return retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      await lockMonitorState(tx, componentId)
      const downtime = await lockDowntime(tx, id, componentId)
      if (!downtime) return refusals.notFound()
      return fn(tx, downtime, await readMonitor(tx, componentId))
    })
  )
}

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
      })
      .from(statusIncidents)
      .where(
        and(eq(statusIncidents.id, downtime.reopenIncidentId), isNull(statusIncidents.deletedAt))
      )
      .for('no key update')
    if (previous?.status === 'resolved') {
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
      componentId,
      title: postTitle(downtime.draftTitle, monitor, words),
      body: args.past
        ? words.wasUnavailable(
            publicNameOf(monitor),
            minutesBetween(downtime.startedAt, downtime.endedAt ?? now)
          )
        : postBody(downtime.draftBody, monitor, words),
      componentStatus: monitor.downStatus,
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
  return withLockedDowntime(id, async (tx, downtime, monitor) => {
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
  })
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
  return withLockedDowntime(id, async (tx, downtime, monitor) => {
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
  })
}

function refuseUnlessNotPosted(downtime: DowntimeRow): DowntimeRefusal | null {
  if (downtime.state === 'posted') return refusals.alreadyPosted(downtime.postedAt)
  if (downtime.state === 'dismissed') return refusals.dismissed()
  return null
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

// ============================================================================
// Snooze, Not an outage
// ============================================================================

/**
 * Snooze until a time: the Not posted incident posts then if the monitor is
 * still Down (and the guard passes), and who snoozed it until when stays on
 * the row for History (no one, for a workflow's Snooze step). Refused once
 * posted, dismissed or recovered.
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
  return withLockedDowntime(id, async (tx, downtime) => {
    const refused = refuseUnlessNotPosted(downtime)
    if (refused) return refused
    if (downtime.endedAt) return refusals.recovered()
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
  })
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
  return withLockedDowntime(id, async (tx, downtime) => {
    if (downtime.state === 'posted') return refusals.alreadyPosted(downtime.postedAt)
    if (downtime.state === 'dismissed') return { ok: true as const }
    const now = new Date()
    await tx
      .update(statusMonitorDowntimes)
      .set({
        state: 'dismissed',
        dismissedBy: principalId,
        dismissedAt: now,
        postBlockedReason: null,
        updatedAt: now,
      })
      .where(eq(statusMonitorDowntimes.id, downtime.id))
    return { ok: true as const }
  })
}

/**
 * Edit a Not posted incident's draft title and message. Editing is not acting:
 * the post time stays where it is. Refused once posted or dismissed.
 */
export async function updateDowntimeDraft(
  id: StatusMonitorDowntimeId,
  draft: { title: string; body: string }
): Promise<DowntimeActionResult> {
  return withLockedDowntime(id, async (tx, downtime) => {
    const refused = refuseUnlessNotPosted(downtime)
    if (refused) return refused
    await tx
      .update(statusMonitorDowntimes)
      .set({ draftTitle: draft.title.trim(), draftBody: draft.body.trim(), updatedAt: new Date() })
      .where(eq(statusMonitorDowntimes.id, downtime.id))
    return { ok: true as const }
  })
}

/**
 * Undo Not an outage. An ongoing one is Not posted again with a fresh
 * minimum hold, so undoing a dismissal never posts it on the next tick.
 */
export async function undoDismissDowntime(
  id: StatusMonitorDowntimeId
): Promise<DowntimeActionResult> {
  return withLockedDowntime(id, async (tx, downtime) => {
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
              postBlockedReason: null,
            }),
        updatedAt: now,
      })
      .where(eq(statusMonitorDowntimes.id, downtime.id))
    return { ok: true as const }
  })
}

export { postBody, postTitle }
