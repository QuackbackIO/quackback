/**
 * Helpers for the maintenance window specs (e2e/tests/status/).
 *
 * Windows made here are silent unless a test asks for posting: a posted
 * window emails every page subscriber in the workspace once. Each test
 * deletes what it made (`deleteMadeWindows` in afterEach), which also takes
 * an upcoming posted occurrence off the page.
 */
import type { APIRequestContext } from '@playwright/test'
import { fromUuid, toUuid } from '@quackback/ids'
import { supportDb } from '../support/db'
import { callServerFn } from '../support/server-fns'
import { must } from './status'

export interface MaintenanceWindowInput {
  title: string
  message?: string
  componentIds: string[]
  postOnStatusPage?: boolean
  /** Minutes from now the first occurrence starts (to the minute, UTC). */
  startMin?: number
  durationMinutes?: number
  repeat?: 'none' | 'daily' | 'weekly' | 'monthly'
  repeatDays?: number[]
}

export interface MaintenanceWindowView {
  id: string
  title: string
  postOnStatusPage: boolean
  incidentId: string | null
  state: string
}

const madeWindows = new Set<string>()

/** A window through the editor's server function, in UTC. */
export async function createMaintenanceWindow(
  api: APIRequestContext,
  input: MaintenanceWindowInput
): Promise<MaintenanceWindowView> {
  const start = new Date(
    Math.floor((Date.now() + (input.startMin ?? 60) * 60_000) / 60_000) * 60_000
  )
  const w = await must<MaintenanceWindowView>(api, 'createStatusMaintenanceWindowFn', {
    title: input.title,
    message: input.message ?? `${input.title} message`,
    componentIds: input.componentIds,
    postOnStatusPage: input.postOnStatusPage ?? false,
    startsOn: start.toISOString().slice(0, 10),
    startTime: start.toISOString().slice(11, 16),
    timezone: 'UTC',
    durationMinutes: input.durationMinutes ?? 30,
    repeat: input.repeat ?? 'none',
    repeatDays: input.repeatDays ?? [],
  })
  madeWindows.add(w.id)
  return w
}

/** Delete a window made through the UI with the rest, after the test. */
export function trackWindow(id: string): void {
  madeWindows.add(id)
}

/** Delete the windows this worker made. Call in afterEach. */
export async function deleteMadeWindows(api: APIRequestContext): Promise<void> {
  const ids = [...madeWindows]
  madeWindows.clear()
  for (const id of ids) await callServerFn(api, 'deleteStatusMaintenanceWindowFn', { id })
}

export interface WindowRowDb {
  title: string
  starts_on: string
  start_time: string
  timezone: string
  duration_minutes: number
  repeat: string
  post_on_status_page: boolean
  occurrence_start_at: Date | null
  occurrence_end_at: Date | null
  last_ended_at: Date | null
  incident_id: string | null
  announced_at: Date | null
}

const windowUuid = (id: string) => toUuid(id as `status_window_${string}`)

export async function windowRow(id: string): Promise<WindowRowDb> {
  const [row] = await supportDb()<WindowRowDb[]>`
    SELECT title, to_char(starts_on, 'YYYY-MM-DD') AS starts_on, start_time, timezone,
      duration_minutes, repeat, post_on_status_page, occurrence_start_at, occurrence_end_at,
      last_ended_at, incident_id, announced_at
    FROM status_maintenance_windows WHERE id = ${windowUuid(id)}`
  if (!row) throw new Error(`no maintenance window ${id}`)
  return {
    ...row,
    incident_id: row.incident_id ? fromUuid('status_incident', row.incident_id) : null,
  }
}

/** The newest window with this title (one made through the UI). */
export async function windowIdByTitle(title: string): Promise<string> {
  const [row] = await supportDb()<{ id: string }[]>`
    SELECT id FROM status_maintenance_windows WHERE title = ${title}
    ORDER BY created_at DESC LIMIT 1`
  if (!row) throw new Error(`no maintenance window titled ${title}`)
  return fromUuid('status_window', row.id)
}

/**
 * Move a window's schedule so its current occurrence ended a minute ago, the
 * way the clock would; the window sweep then moves it on. Only this window
 * is due, so a wall-clock sweep moves nobody else's.
 */
export async function endWindowOccurrence(id: string): Promise<void> {
  const start = new Date(Math.floor((Date.now() - 31 * 60_000) / 60_000) * 60_000)
  await supportDb()`
    UPDATE status_maintenance_windows SET
      starts_on = ${start.toISOString().slice(0, 10)}::date,
      start_time = ${start.toISOString().slice(11, 16)},
      occurrence_start_at = ${start},
      occurrence_end_at = ${new Date(start.getTime() + 30 * 60_000)}
    WHERE id = ${windowUuid(id)}`
}
