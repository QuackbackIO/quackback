/**
 * Measured uptime for a checked monitor's public bar, kept pure: no DB
 * access. A day's uptime is the share of its measured time that no downtime
 * covers, where measured time is when the monitor was being checked, less
 * posted maintenance and the current pause. The day's colour is the worst
 * "When down, show as" status a downtime reached in measured time.
 *
 * Uptime comes from monitor-level downtimes (the quorum's transitions), never
 * from one location's check counts. Downtimes dismissed as Not an outage are
 * left out by the caller.
 */
import type { StatusComponentStatus } from '@/lib/server/db'
import { SEVERITY_ORDER } from '@/lib/shared/status-calc'
import type { UptimeDay } from './status.types'

export const DAY_MS = 24 * 60 * 60 * 1000
export const HOUR_MS = 60 * 60 * 1000

/** A half-open time span `[start, end)` in epoch milliseconds. */
export interface Span {
  start: number
  end: number
}

export interface DownSpan extends Span {
  /** What the monitor showed as while down. */
  status: StatusComponentStatus
}

export interface MeasuredTimeline {
  /** When the monitor was being checked. */
  checked: Span[]
  /** Time left out entirely: posted maintenance windows and the current pause. */
  excluded: Span[]
  /** Downtimes that count. */
  down: DownSpan[]
}

/** Sorted, with overlapping and touching spans merged; empty spans dropped. */
export function mergeSpans(spans: readonly Span[]): Span[] {
  const sorted = spans.filter((s) => s.end > s.start).sort((a, b) => a.start - b.start)
  const merged: Span[] = []
  for (const span of sorted) {
    const last = merged[merged.length - 1]
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end)
    else merged.push({ start: span.start, end: span.end })
  }
  return merged
}

/** `spans` less `cut`; both merged. */
function subtractSpans(spans: readonly Span[], cut: readonly Span[]): Span[] {
  const out: Span[] = []
  for (const span of spans) {
    let cursor = span.start
    for (const c of cut) {
      if (c.end <= cursor || c.start >= span.end) continue
      if (c.start > cursor) out.push({ start: cursor, end: c.start })
      cursor = Math.max(cursor, c.end)
      if (cursor >= span.end) break
    }
    if (cursor < span.end) out.push({ start: cursor, end: span.end })
  }
  return out
}

/** Milliseconds of `[from, to)` the merged `spans` cover. */
function coveredMs(spans: readonly Span[], from: number, to: number): number {
  let total = 0
  for (const s of spans) {
    const start = Math.max(s.start, from)
    const end = Math.min(s.end, to)
    if (end > start) total += end - start
  }
  return total
}

/** The measured spans of a timeline: checked time less excluded time. */
export function measuredSpans(timeline: MeasuredTimeline): Span[] {
  return subtractSpans(mergeSpans(timeline.checked), mergeSpans(timeline.excluded))
}

export interface RangeMeasure {
  /** Measured milliseconds in the range. */
  measuredMs: number
  /** Measured milliseconds no downtime covers. */
  upMs: number
  /** The worst status a downtime reached in measured time; null with none. */
  worst: StatusComponentStatus | null
}

/** The overlap of two merged span lists, merged. */
function intersectSpans(a: readonly Span[], b: readonly Span[]): Span[] {
  const out: Span[] = []
  let i = 0
  let j = 0
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i].start, b[j].start)
    const end = Math.min(a[i].end, b[j].end)
    if (end > start) out.push({ start, end })
    if (a[i].end < b[j].end) i++
    else j++
  }
  return out
}

/** Measure `[from, to)` given a timeline's measured spans and its downtimes. */
export function measureRange(
  measured: readonly Span[],
  down: readonly DownSpan[],
  from: number,
  to: number
): RangeMeasure {
  const inRange = intersectSpans(measured, [{ start: from, end: to }])
  const measuredMs = coveredMs(inRange, from, to)
  if (measuredMs === 0) return { measuredMs: 0, upMs: 0, worst: null }
  let worstRank = -1
  const downInRange: Span[] = []
  for (const d of down) {
    const inside = intersectSpans([{ start: d.start, end: d.end }], inRange)
    if (inside.length === 0) continue
    downInRange.push(...inside)
    worstRank = Math.max(worstRank, SEVERITY_ORDER.indexOf(d.status))
  }
  const downMs = coveredMs(mergeSpans(downInRange), from, to)
  return {
    measuredMs,
    upMs: measuredMs - downMs,
    worst: worstRank >= 0 ? SEVERITY_ORDER[worstRank] : null,
  }
}

/** 0-100 to 2 decimal places, or null with nothing measured. */
export function uptimePct(range: Pick<RangeMeasure, 'measuredMs' | 'upMs'>): number | null {
  if (range.measuredMs <= 0) return null
  return Math.round((range.upMs / range.measuredMs) * 10000) / 100
}

/** The first UTC day of a `windowDays` window ending today. */
export function windowStartMs(windowDays: number, now: Date): number {
  const todayStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return todayStart - (windowDays - 1) * DAY_MS
}

/**
 * One entry per UTC day of the window, oldest first, ending today (clipped
 * at `now`). A day with no measured time has a null `uptimePct`.
 */
export function measuredUptimeDays(
  timeline: MeasuredTimeline,
  windowDays: number,
  now: Date
): UptimeDay[] {
  const measured = measuredSpans(timeline)
  const down = timeline.down
  const first = windowStartMs(windowDays, now)
  const nowMs = now.getTime()
  const days: UptimeDay[] = []
  for (let i = 0; i < windowDays; i++) {
    const dayStart = first + i * DAY_MS
    const dayEnd = Math.min(dayStart + DAY_MS, nowMs)
    if (dayEnd <= dayStart) break
    const range = measureRange(measured, down, dayStart, dayEnd)
    days.push({
      date: new Date(dayStart).toISOString().slice(0, 10),
      worstStatus: range.worst ?? 'operational',
      uptimePct: uptimePct(range),
      incidents: 0,
    })
  }
  return days
}

/**
 * The hours a 24-bit mask marks as checked on one UTC day (bit n = hour n),
 * as spans.
 */
export function hourMaskSpans(dayStartMs: number, mask: number): Span[] {
  const spans: Span[] = []
  for (let hour = 0; hour < 24; hour++) {
    if (mask & (1 << hour)) {
      const start = dayStartMs + hour * HOUR_MS
      spans.push({ start, end: start + HOUR_MS })
    }
  }
  return mergeSpans(spans)
}
