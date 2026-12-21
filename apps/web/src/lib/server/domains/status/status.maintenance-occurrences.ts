/**
 * A maintenance window's occurrences: keeping each posted occurrence's
 * incident in step with its window, and the sweep that moves windows on and
 * lifts holds (status-maintenance-window-sweep-queue.ts).
 *
 * The incident is kept in step after the window's own write commits
 * (`syncOccurrenceIncident`), through the incident service, which opens its
 * own transactions. The created incident emails subscribers only when the
 * window has never been announced (`announced_at`), so a window emails once,
 * when it is first saved with posting on, and never for a repeat or an edit.
 */
import type { StatusComponentId, StatusMaintenanceWindowId } from '@quackback/ids'
import {
  and,
  asc,
  db,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
  statusComponents,
  statusIncidents,
  statusIncidentUpdates,
  statusMaintenanceWindows,
  statusMonitorState,
} from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { componentReadFilter } from '@/lib/server/policy/status'
import { nextOccurrence, type MaintenanceSchedule } from '@/lib/shared/status-maintenance-schedule'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { retryOnDeadlock } from '@/lib/server/utils'
import { createIncident, deleteIncident, updateIncident } from './status.service'
import { releaseMaintenanceHold } from './status.monitor'

const log = logger.child({ component: 'status-maintenance-occurrences' })

class OccurrenceClaimLost extends Error {}

type WindowRow = typeof statusMaintenanceWindows.$inferSelect

/** What a window's monitors are listed as: the Name on status page beside the Friendly name. */
export interface MaintenanceWindowMonitor {
  id: StatusComponentId
  name: string
  /** The name visitors read; null shows `name`. */
  publicName: string | null
}

export function scheduleOf(
  w: Pick<
    MaintenanceSchedule,
    'startsOn' | 'startTime' | 'timezone' | 'durationMinutes' | 'repeat' | 'repeatDays'
  >
): MaintenanceSchedule {
  return {
    startsOn: w.startsOn,
    startTime: w.startTime,
    timezone: w.timezone,
    durationMinutes: w.durationMinutes,
    repeat: w.repeat,
    repeatDays: w.repeatDays,
  }
}

export async function liveMonitors(
  ids: readonly string[]
): Promise<Map<string, MaintenanceWindowMonitor>> {
  if (ids.length === 0) return new Map()
  const rows = await db
    .select({
      id: statusComponents.id,
      name: statusComponents.name,
      publicName: statusComponents.publicName,
    })
    .from(statusComponents)
    .where(
      and(inArray(statusComponents.id, ids as StatusComponentId[]), componentReadFilter('team'))
    )
    .orderBy(asc(statusComponents.name))
  return new Map(rows.map((r) => [r.id, r]))
}

/** Take an occurrence's incident off the page, unless it is already over. */
export async function retireIncident(
  incidentId: NonNullable<WindowRow['incidentId']>
): Promise<void> {
  const [incident] = await db
    .select({ status: statusIncidents.status })
    .from(statusIncidents)
    .where(and(eq(statusIncidents.id, incidentId), isNull(statusIncidents.deletedAt)))
  if (!incident || incident.status === 'completed') return
  await deleteIncident(incidentId)
}

function sameIds(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id))
}

/**
 * Keep a window's occurrence incident in step with the window, as it stands
 * now. A window that should be on the page (posted, not paused, with an
 * occurrence and a live monitor) has an incident for that occurrence: one not
 * over yet is updated to match, and one is created when there is none (or the
 * linked one was completed for an earlier occurrence). A window that should
 * not be on the page has its incident taken off unless it is already over.
 *
 * The created incident emails subscribers only when the window has never
 * been announced. Only the sync that links its incident can commit
 * the incident and its publication event.
 */
export async function syncOccurrenceIncident(id: StatusMaintenanceWindowId): Promise<void> {
  const [w] = await db
    .select()
    .from(statusMaintenanceWindows)
    .where(eq(statusMaintenanceWindows.id, id))
  if (!w) return
  const now = new Date()
  const [linked] = w.incidentId
    ? await db
        .select()
        .from(statusIncidents)
        .where(and(eq(statusIncidents.id, w.incidentId), isNull(statusIncidents.deletedAt)))
    : []
  const live = [...(await liveMonitors(w.componentIds)).keys()] as StatusComponentId[]
  const wanted =
    w.postOnStatusPage &&
    !w.pausedAt &&
    !!w.occurrenceStartAt &&
    !!w.occurrenceEndAt &&
    live.length > 0

  if (!wanted) {
    if (linked && linked.status !== 'completed') await deleteIncident(linked.id)
    if (w.incidentId) {
      await db
        .update(statusMaintenanceWindows)
        .set({ incidentId: null })
        .where(
          and(
            eq(statusMaintenanceWindows.id, id),
            eq(statusMaintenanceWindows.incidentId, w.incidentId)
          )
        )
    }
    return
  }

  const affected = live.map((componentId) => ({
    componentId,
    componentStatus: 'under_maintenance' as const,
  }))

  if (linked && linked.status !== 'completed') {
    const links = await db.query.statusIncidentComponents.findMany({
      where: (t, { eq: eqOp }) => eqOp(t.incidentId, linked.id),
    })
    const changes: Parameters<typeof updateIncident>[1] = {}
    if (linked.title !== w.title) changes.title = w.title
    if (linked.scheduledStartAt?.getTime() !== w.occurrenceStartAt!.getTime()) {
      changes.scheduledStartAt = w.occurrenceStartAt
    }
    if (linked.scheduledEndAt?.getTime() !== w.occurrenceEndAt!.getTime()) {
      changes.scheduledEndAt = w.occurrenceEndAt
    }
    if (
      !sameIds(
        links.map((l) => l.componentId),
        live
      )
    ) {
      changes.affectedComponents = affected
    }
    if (Object.keys(changes).length > 0) {
      await updateIncident(linked.id, changes, { rescheduleOccurrence: true })
    }
    // Visitors read the message as the window's first update; it follows the
    // window until the occurrence starts.
    if (linked.status === 'scheduled') {
      await db
        .update(statusIncidentUpdates)
        .set({ body: w.message })
        .where(
          and(
            eq(statusIncidentUpdates.incidentId, linked.id),
            eq(statusIncidentUpdates.status, 'scheduled'),
            sql`${statusIncidentUpdates.body} <> ${w.message}`,
            // Only the first update: later ones are the team's own words.
            sql`${statusIncidentUpdates.id} = (SELECT u.id FROM status_incident_updates u
              WHERE u.incident_id = ${statusIncidentUpdates.incidentId}
              ORDER BY u.created_at ASC, u.id ASC LIMIT 1)`
          )
        )
    }
    return
  }
  // Completed by hand before this occurrence ended: it stays done.
  if (linked && linked.scheduledStartAt?.getTime() === w.occurrenceStartAt!.getTime()) return

  const announce = !w.announcedAt
  try {
    await createIncident(
      {
        kind: 'maintenance',
        title: w.title,
        status: w.occurrenceStartAt!.getTime() <= now.getTime() ? 'in_progress' : 'scheduled',
        affectedComponents: affected,
        body: w.message,
        scheduledStartAt: w.occurrenceStartAt,
        scheduledEndAt: w.occurrenceEndAt,
        notifySubscribers: announce,
      },
      { principalId: w.createdBy },
      async (tx, incidentId) => {
        const [claimed] = await tx
          .update(statusMaintenanceWindows)
          .set({ incidentId, ...(announce ? { announcedAt: now } : {}) })
          .where(
            and(
              eq(statusMaintenanceWindows.id, id),
              isNull(statusMaintenanceWindows.pausedAt),
              eq(statusMaintenanceWindows.postOnStatusPage, true),
              eq(statusMaintenanceWindows.occurrenceStartAt, w.occurrenceStartAt!),
              announce ? isNull(statusMaintenanceWindows.announcedAt) : undefined,
              w.incidentId
                ? eq(statusMaintenanceWindows.incidentId, w.incidentId)
                : isNull(statusMaintenanceWindows.incidentId)
            )
          )
          .returning({ id: statusMaintenanceWindows.id })
        if (!claimed) throw new OccurrenceClaimLost()
      }
    )
  } catch (error) {
    if (!(error instanceof OccurrenceClaimLost)) throw error
  }
}

// ============================================================================
// The sweep
// ============================================================================

/**
 * When the maintenance window sweep next has work: the earliest occurrence
 * end, or now while a held Down waits for its hold to lift. Null when neither.
 */
export async function nextMaintenanceWindowTickAt(): Promise<Date | null> {
  const result = await db.execute(sql`
    SELECT LEAST(
      (SELECT min(occurrence_end_at) FROM status_maintenance_windows),
      (SELECT now() FROM status_monitor_state WHERE maintenance_held_at IS NOT NULL LIMIT 1)
    ) AS due_at
  `)
  const value = getExecuteRows<{ due_at: Date | string | null }>(result)[0]?.due_at ?? null
  return value === null ? null : value instanceof Date ? value : new Date(value)
}

/**
 * Move every window whose occurrence has ended on to its next one (the first
 * not yet ended, so missed ones are skipped), or to none. Each move is
 * claimed on the end it read, so two sweeps move a window once. A posted
 * window's next occurrence gets its incident, which emails nobody.
 */
export async function advanceMaintenanceWindows(now: Date): Promise<number> {
  const due = await db
    .select()
    .from(statusMaintenanceWindows)
    .where(
      and(
        isNotNull(statusMaintenanceWindows.occurrenceEndAt),
        lte(statusMaintenanceWindows.occurrenceEndAt, now)
      )
    )
  let moved = 0
  for (const w of due) {
    try {
      const next = nextOccurrence(scheduleOf(w), now)
      const [claimed] = await db
        .update(statusMaintenanceWindows)
        .set({
          occurrenceStartAt: next?.startAt ?? null,
          occurrenceEndAt: next?.endAt ?? null,
          lastEndedAt: w.occurrenceEndAt,
          // The ended occurrence's incident completes on its own schedule.
          incidentId: null,
          updatedAt: now,
        })
        .where(
          and(
            eq(statusMaintenanceWindows.id, w.id),
            eq(statusMaintenanceWindows.occurrenceEndAt, w.occurrenceEndAt!)
          )
        )
        .returning({ id: statusMaintenanceWindows.id })
      if (!claimed) continue
      moved++
      if (next) await syncOccurrenceIncident(w.id)
    } catch (err) {
      log.error({ err, window_id: w.id }, 'failed to move a maintenance window on')
    }
  }
  return moved
}

/** Open every held Down whose hold has lifted (`releaseMaintenanceHold`). */
export async function releaseMaintenanceHolds(): Promise<number> {
  const held = await db
    .select({ componentId: statusMonitorState.componentId })
    .from(statusMonitorState)
    .where(isNotNull(statusMonitorState.maintenanceHeldAt))
  let opened = 0
  for (const { componentId } of held) {
    try {
      if ((await retryOnDeadlock(() => releaseMaintenanceHold(componentId))) === 'opened') opened++
    } catch (err) {
      log.error({ err, component_id: componentId }, 'failed to release a maintenance hold')
    }
  }
  return opened
}

export async function runMaintenanceWindowSweep(
  now: Date
): Promise<{ moved: number; opened: number }> {
  const moved = await advanceMaintenanceWindows(now)
  const opened = await releaseMaintenanceHolds()
  return { moved, opened }
}
