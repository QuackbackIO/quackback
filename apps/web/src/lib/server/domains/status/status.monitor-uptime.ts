/**
 * The shapes the admin Monitors screens read, and the uptime arithmetic
 * behind them, kept pure: the share of passing checks, and the share of time
 * no downtime covers (downtimes dismissed as Not an outage are left out).
 */
import type { StatusComponentId } from '@quackback/ids'
import type {
  StatusDowntimeEndReason,
  StatusDowntimeState,
  StatusPostBlockedReason,
} from '@/lib/server/db'

export type MonitorDisplayState = 'up' | 'down' | 'paused' | 'pending'

export interface MonitorOpenDowntime {
  id: string
  startedAt: string
  state: StatusDowntimeState
  /** When an unattended Not posted incident posts; null when it never posts by itself. */
  postAt: string | null
  /** Why the unattended post guard is holding it back; null when it is not. */
  postBlockedReason: StatusPostBlockedReason | null
  snoozedUntil: string | null
  rootCause: string | null
  incidentId: string | null
}

export interface MonitorHealth {
  componentId: StatusComponentId
  state: MonitorDisplayState
  /** When the shown state began: the pause, the open downtime's first failed check for a Down, or else the last state change. */
  since: string | null
  lastCheckedAt: string | null
  lastLatencyMs: number | null
  lastError: string | null
  lastPingAt: string | null
  /** An Inbound alert monitor's last accepted alert. */
  lastAlertAt: string | null
  openDowntime: MonitorOpenDowntime | null
  uptime24h: number | null
  /** The last 24 hours, oldest first: whether each hour had downtime, or null with no data. */
  hours24h: Array<boolean | null>
}

export interface MonitorLimits {
  /** Checked monitors the plan allows; null is no limit. */
  maxMonitors: number | null
  usedMonitors: number
  minIntervalSeconds: number
  /** Locations each monitor may be checked from; null is no limit. */
  maxLocations: number | null
}

/** A location checks can run from: an enabled probe source. */
export interface MonitorLocationOption {
  id: string
  /** The operator's label, or the source id when it has none. */
  label: string
}

export interface MonitorHealthList {
  monitors: MonitorHealth[]
  limits: MonitorLimits
  /** The label of the location checks run from; null when the operator has not named it. */
  locationLabel: string | null
  /** Every location checks can run from, in id order. */
  locations: MonitorLocationOption[]
}

/** One location's view of a monitor checked from more than one. */
export interface MonitorLocationRow {
  sourceId: string
  label: string
  /** This location's verdict; unknown until its first. */
  verdict: 'up' | 'down' | 'unknown'
  lastCheckedAt: string | null
  lastLatencyMs: number | null
  lastError: string | null
  /** Hourly mean response time from this location, the last 24 hours, oldest first. */
  series: Array<{ hourStart: string; avgLatencyMs: number | null }>
}

export interface MonitorSeriesPoint {
  hourStart: string
  checks: number
  failures: number
  avgLatencyMs: number | null
}

export interface MonitorDowntimeRow {
  id: string
  startedAt: string
  endedAt: string | null
  endReason: StatusDowntimeEndReason | null
  state: StatusDowntimeState
  rootCause: string | null
  postAt: string | null
  snoozedUntil: string | null
  snoozedByName: string | null
  dismissedByName: string | null
  incidentId: string | null
}

export interface MonitorDetail {
  health: MonitorHealth
  uptime: { d1: number | null; d7: number | null; d30: number | null }
  avgLatency24h: number | null
  /** Hourly, the last 24 hours, oldest first. */
  series: MonitorSeriesPoint[]
  /** The last 30 days, newest first. */
  downtimes: MonitorDowntimeRow[]
  /** A Heartbeat monitor's ping URL with the token masked; null for other types. */
  maskedPingUrl: string | null
  /** An Inbound alert monitor's webhook URL with the token masked; null for other types. */
  maskedWebhookUrl: string | null
  /** Each location's verdict and timings when checked from more than one; null otherwise. */
  locations: MonitorLocationRow[] | null
}

export type DowntimeSpan = {
  componentId: StatusComponentId
  startedAt: Date
  endedAt: Date | null
  state: StatusDowntimeState
}

/** Milliseconds of `[from, to)` covered by downtimes that count (not dismissed). */
export function downMs(spans: readonly DowntimeSpan[], from: number, to: number): number {
  let total = 0
  for (const span of spans) {
    if (span.state === 'dismissed') continue
    const start = Math.max(span.startedAt.getTime(), from)
    const end = Math.min(span.endedAt?.getTime() ?? to, to)
    if (end > start) total += end - start
  }
  return total
}

/**
 * Whether a downtime dismissed as Not an outage covers any of the hour that
 * starts at `hourStart`. That hour's failed checks were not an outage, so
 * they do not count against uptime, as on the public page.
 */
export function inDismissedDowntime(
  spans: readonly DowntimeSpan[],
  hourStart: number,
  now: number
): boolean {
  const hourEnd = hourStart + 60 * 60_000
  return spans.some(
    (span) =>
      span.state === 'dismissed' &&
      span.startedAt.getTime() < hourEnd &&
      (span.endedAt?.getTime() ?? now) > hourStart
  )
}

/** The share of checks that passed, or null with none. */
export function checkUptime(checks: number, failures: number): number | null {
  return checks > 0 ? (checks - failures) / checks : null
}

/** The share of time since `firstUpAt` within the window that no downtime covers. */
export function timeUptime(
  spans: readonly DowntimeSpan[],
  firstUpAt: Date | null,
  windowStart: number,
  now: number
): number | null {
  if (!firstUpAt) return null
  const from = Math.max(windowStart, firstUpAt.getTime())
  if (from >= now) return null
  return 1 - downMs(spans, from, now) / (now - from)
}
