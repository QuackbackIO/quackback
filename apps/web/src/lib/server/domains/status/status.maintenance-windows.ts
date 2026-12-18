/**
 * Maintenance windows: when checks on a set of monitors are expected to fail.
 *
 * A window is a schedule in its own timezone with an optional repeat
 * (`lib/shared/status-maintenance-schedule.ts`). The row holds one dated
 * occurrence at a time, the one running or next to start; the maintenance
 * sweep moves it on when it ends, skipping any it missed.
 *
 * While an occurrence runs, checks on its monitors confirm no Down and send no
 * alert (`status.maintenance-hold.ts`). A Down held back that way opens as a
 * Not posted incident when the occurrence ends (`releaseMaintenanceHold`).
 *
 * Only a window posted on the status page reaches visitors: each of its
 * occurrences is a maintenance incident (the maintenance scheduler starts
 * and completes it, and the page shows it under Scheduled maintenance). A silent
 * window has no incident row, so no public reader can see it.
 *
 * Subscribers are emailed once per window, when it is first saved with
 * posting on (`announced_at`). Later occurrences, and edits, never email.
 *
 * Occurrence incidents and the sweep are in status.maintenance-occurrences.ts.
 */
import type { PrincipalId, StatusComponentId, StatusMaintenanceWindowId } from '@quackback/ids'
import {
  and,
  asc,
  db,
  eq,
  inArray,
  isNull,
  sql,
  statusComponents,
  statusIncidents,
  statusMaintenanceWindows,
  type StatusMaintenanceRepeat,
} from '@/lib/server/db'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { componentReadFilter } from '@/lib/server/policy/status'
import { nextOccurrence, scheduleProblem } from '@/lib/shared/status-maintenance-schedule'
import {
  liveMonitors,
  retireIncident,
  scheduleOf,
  syncOccurrenceIncident,
  type MaintenanceWindowMonitor,
} from './status.maintenance-occurrences'

export type { MaintenanceWindowMonitor } from './status.maintenance-occurrences'

type WindowRow = typeof statusMaintenanceWindows.$inferSelect

export const MAINTENANCE_REPEATS: readonly StatusMaintenanceRepeat[] = [
  'none',
  'daily',
  'weekly',
  'monthly',
]

export interface MaintenanceWindowInput {
  title: string
  /** What visitors read on a posted window. Required while posting is on. */
  message: string
  componentIds: StatusComponentId[]
  postOnStatusPage: boolean
  startsOn: string
  startTime: string
  timezone: string
  durationMinutes: number
  repeat: StatusMaintenanceRepeat
  repeatDays: number[]
}

export type MaintenanceWindowState = 'in_progress' | 'upcoming' | 'paused' | 'past'

export interface MaintenanceWindowView {
  id: StatusMaintenanceWindowId
  title: string
  message: string
  componentIds: StatusComponentId[]
  /** The live monitors it holds, in name order. */
  monitors: MaintenanceWindowMonitor[]
  postOnStatusPage: boolean
  startsOn: string
  startTime: string
  timezone: string
  durationMinutes: number
  repeat: StatusMaintenanceRepeat
  repeatDays: number[]
  pausedAt: Date | null
  /** The occurrence running or next to start; null once there are no more. */
  occurrenceStartAt: Date | null
  occurrenceEndAt: Date | null
  lastEndedAt: Date | null
  /** The posted occurrence's incident; null for a silent window. */
  incidentId: string | null
  announcedAt: Date | null
  state: MaintenanceWindowState
  createdAt: Date
  updatedAt: Date
}

/** A maintenance incident no window owns: one scheduled through the incidents API or before windows. */
export interface UnownedMaintenance {
  incidentId: string
  title: string
  status: string
  scheduledStartAt: Date | null
  scheduledEndAt: Date | null
  monitorCount: number
}

export interface MaintenanceWindowList {
  windows: MaintenanceWindowView[]
  unowned: UnownedMaintenance[]
}

// ============================================================================
// Validation
// ============================================================================

function invalid(message: string): ValidationError {
  return new ValidationError('VALIDATION_ERROR', message)
}

function validateInput(input: MaintenanceWindowInput): MaintenanceWindowInput {
  const title = input.title.trim()
  if (!title) throw invalid('Title is required')
  if (title.length > 200) throw invalid('Title must not exceed 200 characters')
  const message = input.message.trim()
  if (input.postOnStatusPage && !message) {
    throw invalid('Add a message to visitors, or turn off Post on status page')
  }
  if (message.length > 5000) throw invalid('The message must not exceed 5000 characters')
  if (!MAINTENANCE_REPEATS.includes(input.repeat)) throw invalid('Choose how the window repeats')
  const componentIds = [...new Set(input.componentIds)]
  if (componentIds.length === 0) throw invalid('Add at least one monitor')
  const repeatDays = input.repeat === 'weekly' ? [...new Set(input.repeatDays)].sort() : []
  const fields = { ...input, title, message, componentIds, repeatDays }
  const problem = scheduleProblem(scheduleOf(fields))
  if (problem) throw invalid(problem)
  return fields
}

async function assertLiveMonitors(ids: StatusComponentId[]): Promise<void> {
  const rows = await db
    .select({ id: statusComponents.id })
    .from(statusComponents)
    .where(and(inArray(statusComponents.id, ids), componentReadFilter('team')))
  if (rows.length !== ids.length) {
    throw invalid('A monitor in this window has been deleted. Choose the monitors again.')
  }
}

function notFound(id: string): NotFoundError {
  return new NotFoundError('STATUS_WINDOW_NOT_FOUND', `Maintenance window ${id} not found`)
}

// ============================================================================
// Reads
// ============================================================================

/** In progress, upcoming, paused or past, as of `now`. */
function stateOf(row: WindowRow, runningIncident: boolean, now: Date): MaintenanceWindowState {
  if (row.pausedAt) return 'paused'
  if (!row.occurrenceStartAt || !row.occurrenceEndAt) return 'past'
  const t = now.getTime()
  if (
    runningIncident ||
    (row.occurrenceStartAt.getTime() <= t && row.occurrenceEndAt.getTime() > t)
  ) {
    return 'in_progress'
  }
  return 'upcoming'
}

async function toViews(rows: WindowRow[], now: Date): Promise<MaintenanceWindowView[]> {
  const monitors = await liveMonitors([...new Set(rows.flatMap((r) => r.componentIds))])
  const incidentIds = rows
    .map((r) => r.incidentId)
    .filter((id): id is NonNullable<typeof id> => !!id)
  const running = new Set(
    incidentIds.length === 0
      ? []
      : (
          await db
            .select({ id: statusIncidents.id })
            .from(statusIncidents)
            .where(
              and(
                inArray(statusIncidents.id, incidentIds),
                inArray(statusIncidents.status, ['in_progress', 'verifying']),
                isNull(statusIncidents.deletedAt)
              )
            )
        ).map((r) => r.id)
  )
  return rows.map((row) => {
    const live = [...monitors.values()].filter((m) => row.componentIds.includes(m.id))
    return {
      id: row.id,
      title: row.title,
      message: row.message,
      componentIds: row.componentIds as StatusComponentId[],
      monitors: live,
      postOnStatusPage: row.postOnStatusPage,
      startsOn: row.startsOn,
      startTime: row.startTime,
      timezone: row.timezone,
      durationMinutes: row.durationMinutes,
      repeat: row.repeat,
      repeatDays: row.repeatDays,
      pausedAt: row.pausedAt,
      occurrenceStartAt: row.occurrenceStartAt,
      occurrenceEndAt: row.occurrenceEndAt,
      lastEndedAt: row.lastEndedAt,
      incidentId: row.incidentId,
      announcedAt: row.announcedAt,
      state: stateOf(row, !!row.incidentId && running.has(row.incidentId), now),
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  })
}

export async function getMaintenanceWindow(
  id: StatusMaintenanceWindowId
): Promise<MaintenanceWindowView> {
  const [row] = await db
    .select()
    .from(statusMaintenanceWindows)
    .where(eq(statusMaintenanceWindows.id, id))
  if (!row) throw notFound(id)
  const [view] = await toViews([row], new Date())
  return view
}

/**
 * Every window, soonest occurrence first and past ones by when they last
 * ended, plus the maintenance incidents no window owns that are not over yet.
 */
export async function listMaintenanceWindows(): Promise<MaintenanceWindowList> {
  const now = new Date()
  const rows = await db
    .select()
    .from(statusMaintenanceWindows)
    .orderBy(
      sql`${statusMaintenanceWindows.occurrenceStartAt} ASC NULLS LAST`,
      sql`${statusMaintenanceWindows.lastEndedAt} DESC NULLS LAST`,
      asc(statusMaintenanceWindows.createdAt)
    )
  const unownedRows = await db
    .select({
      incidentId: statusIncidents.id,
      title: statusIncidents.title,
      status: statusIncidents.status,
      scheduledStartAt: statusIncidents.scheduledStartAt,
      scheduledEndAt: statusIncidents.scheduledEndAt,
      monitorCount: sql<number>`(SELECT count(*)::int FROM status_incident_components ic WHERE ic.incident_id = ${statusIncidents.id})`,
    })
    .from(statusIncidents)
    .where(
      and(
        eq(statusIncidents.kind, 'maintenance'),
        isNull(statusIncidents.deletedAt),
        inArray(statusIncidents.status, ['scheduled', 'in_progress', 'verifying']),
        sql`NOT EXISTS (SELECT 1 FROM status_maintenance_windows w WHERE w.incident_id = ${statusIncidents.id})`
      )
    )
    .orderBy(asc(statusIncidents.scheduledStartAt))
  return {
    windows: await toViews(rows, now),
    unowned: unownedRows,
  }
}

// ============================================================================
// Writes
// ============================================================================

/** Create a window. A posted one is announced to subscribers now, once. */
export async function createMaintenanceWindow(
  input: MaintenanceWindowInput,
  author: { principalId: PrincipalId | null }
): Promise<MaintenanceWindowView> {
  const fields = validateInput(input)
  const occurrence = nextOccurrence(scheduleOf(fields), new Date())
  if (!occurrence) throw invalid('This window ends in the past. Choose a later date or time.')
  await assertLiveMonitors(fields.componentIds)

  const [row] = await db
    .insert(statusMaintenanceWindows)
    .values({
      ...fields,
      occurrenceStartAt: occurrence.startAt,
      occurrenceEndAt: occurrence.endAt,
      createdBy: author.principalId,
    })
    .returning()
  await syncOccurrenceIncident(row.id)
  return getMaintenanceWindow(row.id)
}

/**
 * Edit a window: any field, merged over what it holds. A changed schedule
 * moves the occurrence to the first one not yet ended under the new rule.
 */
export async function updateMaintenanceWindow(
  id: StatusMaintenanceWindowId,
  patch: Partial<MaintenanceWindowInput> & { paused?: boolean }
): Promise<MaintenanceWindowView> {
  const [existing] = await db
    .select()
    .from(statusMaintenanceWindows)
    .where(eq(statusMaintenanceWindows.id, id))
  if (!existing) throw notFound(id)

  const merged: MaintenanceWindowInput = {
    title: patch.title ?? existing.title,
    message: patch.message ?? existing.message,
    componentIds: patch.componentIds ?? (existing.componentIds as StatusComponentId[]),
    postOnStatusPage: patch.postOnStatusPage ?? existing.postOnStatusPage,
    startsOn: patch.startsOn ?? existing.startsOn,
    startTime: patch.startTime ?? existing.startTime,
    timezone: patch.timezone ?? existing.timezone,
    durationMinutes: patch.durationMinutes ?? existing.durationMinutes,
    repeat: patch.repeat ?? existing.repeat,
    repeatDays: patch.repeatDays ?? existing.repeatDays,
  }
  const fields = validateInput(merged)
  if (patch.componentIds) await assertLiveMonitors(fields.componentIds)

  const schedule = scheduleOf(fields)
  const scheduleChanged = JSON.stringify(schedule) !== JSON.stringify(scheduleOf({ ...existing }))
  let occurrence: { occurrenceStartAt: Date | null; occurrenceEndAt: Date | null } = {
    occurrenceStartAt: existing.occurrenceStartAt,
    occurrenceEndAt: existing.occurrenceEndAt,
  }
  if (scheduleChanged) {
    const next = nextOccurrence(schedule, new Date())
    if (!next) throw invalid('This window ends in the past. Choose a later date or time.')
    occurrence = { occurrenceStartAt: next.startAt, occurrenceEndAt: next.endAt }
  }

  const [row] = await db
    .update(statusMaintenanceWindows)
    .set({
      ...fields,
      ...occurrence,
      ...(patch.paused === undefined ? {} : { pausedAt: pauseTime(patch.paused) }),
      updatedAt: new Date(),
    })
    .where(eq(statusMaintenanceWindows.id, id))
    .returning()
  if (!row) throw notFound(id)
  await syncOccurrenceIncident(id)
  return getMaintenanceWindow(id)
}

function pauseTime(paused: boolean) {
  return paused ? sql`COALESCE(${statusMaintenanceWindows.pausedAt}, now())` : null
}

/** Pause a window (it holds nothing and posts nothing) or resume it. */
export async function setMaintenanceWindowPaused(
  id: StatusMaintenanceWindowId,
  paused: boolean
): Promise<MaintenanceWindowView> {
  const now = new Date()
  const [row] = await db
    .update(statusMaintenanceWindows)
    .set({
      pausedAt: pauseTime(paused),
      updatedAt: now,
    })
    .where(eq(statusMaintenanceWindows.id, id))
    .returning()
  if (!row) throw notFound(id)
  await syncOccurrenceIncident(id)
  return getMaintenanceWindow(id)
}

/** Delete a window. Its occurrence's incident, unless already over, goes with it. */
export async function deleteMaintenanceWindow(id: StatusMaintenanceWindowId): Promise<void> {
  const [row] = await db
    .delete(statusMaintenanceWindows)
    .where(eq(statusMaintenanceWindows.id, id))
    .returning()
  if (!row) throw notFound(id)
  if (row.incidentId) await retireIncident(row.incidentId)
}
