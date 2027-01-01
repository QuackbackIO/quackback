/**
 * Pure derivation functions for the Status page (Status Product Spec §5).
 * No DB access — unit-testable in isolation.
 *
 * The worst-of derivations (top-level status, impact) live in
 * `@/lib/shared/status-calc` so client composers can preview them without a
 * server round trip; this module re-exports them for domain callers and adds
 * the server-only uptime derivation.
 */
import type { StatusComponentStatus, StatusIncidentImpact } from '@/lib/server/db'
import type { UptimeDay } from './status.types'
import {
  SEVERITY_ORDER,
  deriveImpact,
  deriveTopLevelStatus,
  deriveViewerImpact,
  type StatusCalcComponentStatus,
  type StatusCalcImpact,
} from '@/lib/shared/status-calc'

export { deriveImpact, deriveTopLevelStatus, deriveViewerImpact }

// Compile-time pin: the shared module's literal unions must stay identical
// to the schema enums. A pgEnum change that isn't mirrored in
// lib/shared/status-calc.ts fails typecheck here.
const _componentStatusPin: readonly StatusComponentStatus[] = SEVERITY_ORDER
const _componentStatusPinReverse: readonly StatusCalcComponentStatus[] =
  [] as StatusComponentStatus[]
const _impactPin: StatusIncidentImpact = 'none' as StatusCalcImpact
const _impactPinReverse: StatusCalcImpact = 'none' as StatusIncidentImpact
void _componentStatusPin
void _componentStatusPinReverse
void _impactPin
void _impactPinReverse

/** Statuses that do NOT count against uptime (Status Product Spec §2, decision 2). */
export const UPTIME_STATUSES: ReadonlySet<StatusComponentStatus> = new Set<StatusComponentStatus>([
  'operational',
  'under_maintenance',
])

export interface UptimeStatusEvent {
  status: StatusComponentStatus
  createdAt: Date
}

/**
 * The status in effect over `[windowStartMs, nowMs)` as step segments, from
 * an append-only status-event log. A status holds from its `createdAt` until
 * the next event; `initialStatus` holds at the window start when no event
 * predates it.
 */
export function statusSegments(
  events: UptimeStatusEvent[],
  initialStatus: StatusComponentStatus,
  windowStartMs: number,
  nowMs: number
): { start: number; end: number; status: StatusComponentStatus }[] {
  const sorted = [...events]
    .filter((e) => e.createdAt.getTime() <= nowMs)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())

  // Status in effect at windowStartMs: the last event at or before it, else the baseline.
  let currentStatus = initialStatus
  for (const e of sorted) {
    if (e.createdAt.getTime() > windowStartMs) break
    currentStatus = e.status
  }

  const segments: { start: number; end: number; status: StatusComponentStatus }[] = []
  let cursor = windowStartMs
  for (const e of sorted) {
    const t = e.createdAt.getTime()
    if (t <= windowStartMs) continue
    if (t > cursor) {
      segments.push({ start: cursor, end: t, status: currentStatus })
      cursor = t
    }
    currentStatus = e.status
  }
  if (cursor < nowMs) segments.push({ start: cursor, end: nowMs, status: currentStatus })
  return segments
}

/** A past incident or maintenance window someone logged, on one service. */
export interface LoggedPast {
  start: number
  end: number
  status: StatusComponentStatus
}

/**
 * The status history with the logged past added. Logging something already
 * over writes no status event, so its span is laid over the events here: the
 * worse of the two statuses holds while it lasts, and what the events say
 * holds again when it ends.
 */
export function withLoggedPast(
  events: UptimeStatusEvent[],
  logged: LoggedPast[],
  initialStatus: StatusComponentStatus
): UptimeStatusEvent[] {
  if (logged.length === 0) return events
  const sorted = [...events].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
  const times = new Set(sorted.map((e) => e.createdAt.getTime()))
  for (const { start, end } of logged) times.add(start).add(end)

  let next = 0
  let recorded = initialStatus
  return [...times]
    .sort((a, b) => a - b)
    .map((t) => {
      while (next < sorted.length && sorted[next].createdAt.getTime() <= t) {
        recorded = sorted[next++].status
      }
      const running = logged.filter((l) => l.start <= t && t < l.end).map((l) => l.status)
      return { status: deriveTopLevelStatus([recorded, ...running]), createdAt: new Date(t) }
    })
}

/**
 * Derive a daily uptime series from an append-only status-event log
 * ({@link statusSegments}).
 *
 * For each UTC day, `worstStatus` is the worst status active at any point
 * during the day; `uptimePct` is the time-weighted share of that day spent
 * in an uptime status (`operational` / `under_maintenance`). The final day
 * (today) is clipped at `now`, not the full 24h.
 *
 * Returns `windowDays` entries in ascending date order, ending today (UTC).
 */
export function deriveUptimeDays(
  events: UptimeStatusEvent[],
  initialStatus: StatusComponentStatus,
  windowDays: number,
  now: Date = new Date()
): UptimeDay[] {
  const DAY_MS = 24 * 60 * 60 * 1000
  const nowMs = now.getTime()
  const todayStartMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  const windowStartMs = todayStartMs - (windowDays - 1) * DAY_MS
  const segments = statusSegments(events, initialStatus, windowStartMs, nowMs)

  const days: UptimeDay[] = []
  for (let i = 0; i < windowDays; i++) {
    const dayStart = windowStartMs + i * DAY_MS
    const dayEnd = Math.min(dayStart + DAY_MS, nowMs)
    if (dayEnd <= dayStart) break // future day (window extends past `now`)

    let upMs = 0
    let totalMs = 0
    let worstRank = 0
    for (const seg of segments) {
      const overlapStart = Math.max(seg.start, dayStart)
      const overlapEnd = Math.min(seg.end, dayEnd)
      if (overlapEnd <= overlapStart) continue
      const duration = overlapEnd - overlapStart
      totalMs += duration
      if (UPTIME_STATUSES.has(seg.status)) upMs += duration
      const rank = SEVERITY_ORDER.indexOf(seg.status)
      if (rank > worstRank) worstRank = rank
    }

    days.push({
      date: new Date(dayStart).toISOString().slice(0, 10),
      worstStatus: SEVERITY_ORDER[worstRank],
      uptimePct: totalMs > 0 ? Math.round((upMs / totalMs) * 10000) / 100 : 100,
      incidents: 0,
    })
  }
  return days
}
