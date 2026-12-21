/**
 * The one recompute of a service's public status (`recompute`), and the
 * writes of a manual monitor's own status that feed it. Every status write
 * path calls `recompute` after changing what decides it.
 */
import {
  db,
  eq,
  and,
  isNull,
  asc,
  sql,
  statusComponents,
  statusComponentEvents,
  statusIncidentComponents,
  statusIncidents,
} from '@/lib/server/db'
import type { Transaction } from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import type { StatusComponentId, StatusIncidentId } from '@quackback/ids'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { retryOnDeadlock } from '@/lib/server/utils'
import { writeStatusEvent } from './status.events'
import type { StatusComponentStatus, StatusComponentEventSource } from './status.types'

/** Who sets a manual monitor's status: a person in the admin, or the API. */
type ManualStatusSource = Extract<StatusComponentEventSource, 'manual' | 'api'>

/**
 * Set the status a person chose for a manual monitor (the admin's status
 * picker, or `PATCH {status}` through the API), then recompute what the page
 * shows. The choice is kept in manual_status, apart from what incidents and
 * maintenance apply, so it is still there when they end. A checked monitor's
 * status comes from its check, so it refuses with `MONITOR_CONTROLLED`.
 */
export async function setManualStatus(
  componentId: StatusComponentId,
  status: StatusComponentStatus,
  source: ManualStatusSource
): Promise<void> {
  await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      // Locked first and decided from the locked row, so a change of check
      // type committed meanwhile is seen.
      const [locked] = await tx
        .select({ checkType: statusComponents.checkType })
        .from(statusComponents)
        .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
        .for('no key update')
      if (!locked) {
        throw new NotFoundError(
          'STATUS_COMPONENT_NOT_FOUND',
          `Status component ${componentId} not found`
        )
      }
      assertManualMonitor(locked.checkType)
      await tx
        .update(statusComponents)
        .set({ manualStatus: status, updatedAt: new Date() })
        .where(eq(statusComponents.id, componentId))
      await recompute(componentId, tx, { source })
    })
  )
}

/** Refuse, before anything is written, a status for a checked monitor, so a
 *  request that also edits its details doesn't half apply. setManualStatus
 *  checks again on the locked row. */
export async function assertStatusSettableByHand(componentId: StatusComponentId): Promise<void> {
  const [row] = await db
    .select({ checkType: statusComponents.checkType })
    .from(statusComponents)
    .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
  if (!row) {
    throw new NotFoundError(
      'STATUS_COMPONENT_NOT_FOUND',
      `Status component ${componentId} not found`
    )
  }
  assertManualMonitor(row.checkType)
}

/** A checked monitor's status comes from its check, never from a person. */
function assertManualMonitor(checkType: string): void {
  if (checkType !== 'manual') {
    throw new ConflictError(
      'MONITOR_CONTROLLED',
      "This monitor's status comes from its check, so it can't be set by hand. Post an incident to tell visitors more."
    )
  }
}

/** Sources whose status change announces itself as status.component_changed:
 *  set by hand, through the API, or by a monitor's posted Down and its
 *  recovery. Incident and maintenance changes are announced by their own
 *  events. */
const ANNOUNCED_SOURCES: ReadonlySet<StatusComponentEventSource> = new Set([
  'manual',
  'api',
  'monitor',
])

const STATUS_WEIGHT: Record<StatusComponentStatus, number> = {
  operational: 0,
  under_maintenance: 1,
  degraded_performance: 2,
  partial_outage: 3,
  major_outage: 4,
}

/** What a recompute's change is put down to: its history row's source and
 *  incident, and whether it is announced. */
export interface RecomputeCause {
  source: StatusComponentEventSource
  incidentId?: StatusIncidentId | null
}

/** Whether a row in this status holds its services at their affected status.
 *  Mirrors the active-set filter in recompute's query below. A write
 *  recomputes a row's services only when the row holds them before or after
 *  it; for any other row there is nothing to recompute. */
export function holdsComponents(kind: string, status: string): boolean {
  if (kind === 'incident') return status !== 'resolved'
  return status === 'in_progress' || status === 'verifying'
}

/**
 * The one place a service's public status is decided. It is the worst of:
 *
 * - the status each open incident applies to it,
 * - the status a running maintenance window applies to it,
 * - its own base: what the check last published (a checked monitor), or the
 *   status a person set (a manual or paused monitor; never set reads
 *   operational).
 *
 * Every `status_incidents` row is posted: a monitor's Down that nobody has
 * posted lives only on its downtime row until Post creates the incident, so
 * an unposted outage never reaches the page.
 *
 * Every write that can change one of those inputs calls this, in its own
 * transaction, after making the change: a status set by hand, an incident
 * created, edited, moved on or deleted, a window starting or ending, and a
 * monitor's Down being posted or recovering. A change writes the history row
 * uptime bars are drawn from, tagged with its cause, and a hand-set change is
 * announced as status.component_changed (not on a hidden monitor, which has no
 * public status to announce). An unchanged status writes nothing.
 *
 * A soft-deleted service is skipped rather than thrown on: it is off the page
 * and has no live status, but an incident that still links to it must stay
 * resolvable, reopenable and deletable.
 *
 * Lock order, one for every status write: the monitor's state row, then its
 * downtime row, then the incident row, then services in id order
 * (recomputeComponents). Each write takes only the ones it needs. Deleting a
 * group can't be ordered (its ON DELETE SET NULL updates the group's services
 * in scan order), so Postgres may abort one side of that cycle, and status
 * writes run in retryOnDeadlock.
 *
 * The service is locked NO KEY UPDATE before reading what holds it. Two
 * writes sharing a service then serialise, and the second reads the first's
 * result instead of restoring a status neither still sets. Not FOR UPDATE: a
 * caller has usually just inserted a link to this service, whose foreign key
 * check holds KEY SHARE on the row, and two writes linking the same service
 * would each wait on the other's.
 */
export async function recompute(
  componentId: StatusComponentId,
  tx: Transaction,
  cause: RecomputeCause
): Promise<void> {
  const [component] = await tx
    .select()
    .from(statusComponents)
    .where(and(eq(statusComponents.id, componentId), componentReadFilter('team')))
    .for('no key update')
  if (!component) return

  const holds = await tx
    .select({ status: statusIncidentComponents.componentStatus })
    .from(statusIncidentComponents)
    .innerJoin(statusIncidents, eq(statusIncidents.id, statusIncidentComponents.incidentId))
    .where(
      and(
        eq(statusIncidentComponents.componentId, componentId),
        isNull(statusIncidents.deletedAt),
        sql`(
          (${statusIncidents.kind} = 'incident' and ${statusIncidents.status} <> 'resolved')
          or
          (${statusIncidents.kind} = 'maintenance' and ${statusIncidents.status} in ('in_progress', 'verifying'))
        )`
      )
    )
  const status = worst([baseStatus(component), ...holds.map((h) => h.status)])
  if (status === component.status) return

  await tx
    .update(statusComponents)
    .set({ status, updatedAt: new Date() })
    .where(eq(statusComponents.id, componentId))
  await tx.insert(statusComponentEvents).values({
    componentId,
    status,
    source: cause.source,
    recomputed: true,
    incidentId: cause.incidentId ?? null,
  })
  if (ANNOUNCED_SOURCES.has(cause.source) && component.visibility !== 'hidden') {
    await writeStatusEvent(
      'status.component_changed',
      { type: 'service', displayName: cause.source },
      {
        componentId,
        componentName: component.name,
        previousStatus: component.status,
        status,
        source: cause.source,
      },
      tx
    )
  }
}

/** The most severe of these statuses. */
function worst(statuses: StatusComponentStatus[]): StatusComponentStatus {
  return statuses.reduce((a, b) => (STATUS_WEIGHT[b] > STATUS_WEIGHT[a] ? b : a), 'operational')
}

/**
 * A service's status before incidents and maintenance. A paused monitor is
 * not checked, so it shows the status a person set, like a manual one.
 */
function baseStatus(component: typeof statusComponents.$inferSelect): StatusComponentStatus {
  if (component.checkType === 'manual' || component.pausedAt) {
    return component.manualStatus ?? 'operational'
  }
  return component.publishedCheckState === 'down' ? component.downStatus : 'operational'
}

/** Recompute several services in one write, in id order (see recompute). */
export async function recomputeComponents(
  componentIds: Iterable<StatusComponentId>,
  tx: Transaction,
  cause: RecomputeCause
): Promise<void> {
  for (const componentId of [...new Set(componentIds)].sort()) {
    await recompute(componentId, tx, cause)
  }
}

/**
 * Resolve an incident as a partial recovery: each manual monitor it held
 * keeps the status this incident applied to it, as if a person had set it
 * (or the status a person set, if that is worse). A later incident ending
 * then doesn't quietly restore it, and what other open incidents apply is
 * not carried over. A checked monitor's status stays with its check. Locked
 * in id order, like recomputeComponents.
 */
export async function keepAppliedStatus(
  incidentId: StatusIncidentId,
  tx: Transaction
): Promise<void> {
  const held = await tx
    .select({
      id: statusComponents.id,
      manualStatus: statusComponents.manualStatus,
      applied: statusIncidentComponents.componentStatus,
    })
    .from(statusComponents)
    .innerJoin(
      statusIncidentComponents,
      and(
        eq(statusIncidentComponents.componentId, statusComponents.id),
        eq(statusIncidentComponents.incidentId, incidentId)
      )
    )
    .where(and(eq(statusComponents.checkType, 'manual'), componentReadFilter('team')))
    .orderBy(asc(statusComponents.id))
    .for('no key update', { of: statusComponents })
  for (const row of held) {
    const kept = worst([row.manualStatus ?? 'operational', row.applied])
    if (kept === row.manualStatus) continue
    await tx
      .update(statusComponents)
      .set({ manualStatus: kept, updatedAt: new Date() })
      .where(eq(statusComponents.id, row.id))
  }
}
