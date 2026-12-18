/**
 * What the admin reads about monitors: each one's state, last check, open
 * downtime and 24 hour uptime for the Monitors list, and for one monitor its
 * uptime over 24 hours, 7 and 30 days, an hourly response-time series and its
 * downtimes. Read-only; nothing here takes a lock.
 *
 * - **State** shown to a person is Up, Down, Paused or Pending. A paused
 *   monitor reads Paused whatever its last state; a stored `unknown` (no
 *   source could decide) reads Pending.
 * - **Uptime** of a probed monitor is the share of passing checks in the
 *   window, from the hourly rollups, so paused time (no checks) is left out;
 *   failures in an hour a downtime dismissed as Not an outage covers count
 *   as passes.
 *   A Heartbeat monitor has no rollups: its uptime is the share of time since
 *   its first Up not covered by a downtime. Downtimes dismissed as Not an
 *   outage are not counted. Null when nothing was measured in the window.
 * - **Latency** is the mean of each hour's checks over every source.
 */
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  db,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  ne,
  notInArray,
  or,
  principal,
  sql,
  statusComponents,
  statusGroupDrafts,
  statusMonitorDowntimes,
  statusMonitorRollups,
  statusMonitorSourceState,
  statusMonitorState,
} from '@/lib/server/db'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { monitorIntervalFloor } from '@/lib/server/domains/settings/status-monitor-limits'
import { componentReadFilter } from '@/lib/server/policy/status'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import { decisionColumns, withGroupDraft } from './status.monitor-group'
import { heartbeatPingUrl } from './status.heartbeat'
import { draftsWaitingMonitors, shownHold, type MonitorFacts } from './status.monitor-held'
import { maskedInboundWebhookUrl } from './status.inbound-alert'
import { PUSH_SOURCE_IDS, isPushType, monitorSourceRegistry } from './status.monitor-sources'
import { locationOptions, monitorLocationRows } from './status.monitor-locations'
import {
  checkUptime,
  downMs,
  inDismissedDowntime,
  timeUptime,
  type MonitorDetail,
  type MonitorDisplayState,
  type MonitorHealth,
  type MonitorHealthList,
} from './status.monitor-uptime'

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS

type HealthComponent = {
  id: StatusComponentId
  checkType: string
  pausedAt: Date | null
  firstUpAt: Date | null
  visibility: string
}

function displayState(component: HealthComponent, stored: string | null): MonitorDisplayState {
  if (component.pausedAt) return 'paused'
  return stored === 'up' || stored === 'down' ? stored : 'pending'
}

/** The hour a time falls in, as epoch ms. */
function hourOf(ms: number): number {
  return Math.floor(ms / HOUR_MS) * HOUR_MS
}

type RollupRow = {
  componentId: StatusComponentId
  bucketStart: Date
  checks: number
  failures: number
  latencyCount: number
  latencySumMs: number
}

/** Rollups summed over sources, per component and hour. */
async function readRollups(
  componentIds: StatusComponentId[],
  since: Date
): Promise<Map<StatusComponentId, Map<number, Omit<RollupRow, 'componentId' | 'bucketStart'>>>> {
  const out = new Map<
    StatusComponentId,
    Map<number, Omit<RollupRow, 'componentId' | 'bucketStart'>>
  >()
  if (componentIds.length === 0) return out
  const rows = await db
    .select({
      componentId: statusMonitorRollups.componentId,
      bucketStart: statusMonitorRollups.bucketStart,
      checks: sql<number>`sum(${statusMonitorRollups.checks})::int`,
      failures: sql<number>`sum(${statusMonitorRollups.failures})::int`,
      latencyCount: sql<number>`sum(${statusMonitorRollups.latencyCount})::int`,
      latencySumMs: sql<number>`sum(${statusMonitorRollups.latencySumMs})::float8`,
    })
    .from(statusMonitorRollups)
    .where(
      and(
        inArray(statusMonitorRollups.componentId, componentIds),
        gte(statusMonitorRollups.bucketStart, since)
      )
    )
    .groupBy(statusMonitorRollups.componentId, statusMonitorRollups.bucketStart)
  for (const row of rows) {
    const hours = out.get(row.componentId) ?? new Map()
    const at = row.bucketStart.getTime()
    const prev = hours.get(at)
    hours.set(at, {
      checks: (prev?.checks ?? 0) + row.checks,
      failures: (prev?.failures ?? 0) + row.failures,
      latencyCount: (prev?.latencyCount ?? 0) + row.latencyCount,
      latencySumMs: (prev?.latencySumMs ?? 0) + Number(row.latencySumMs),
    })
    out.set(row.componentId, hours)
  }
  return out
}

async function readDowntimes(componentIds: StatusComponentId[], since: Date) {
  if (componentIds.length === 0) return []
  const decision = decisionColumns()
  return db
    .select({
      id: statusMonitorDowntimes.id,
      componentId: statusMonitorDowntimes.componentId,
      startedAt: statusMonitorDowntimes.startedAt,
      endedAt: statusMonitorDowntimes.endedAt,
      endReason: statusMonitorDowntimes.endReason,
      state: statusMonitorDowntimes.state,
      rootCause: statusMonitorDowntimes.rootCause,
      postAt: decision.postAt,
      postBlockedReason: decision.postBlockedReason,
      snoozedUntil: decision.snoozedUntil,
      snoozedBy: decision.snoozedBy,
      dismissedBy: statusMonitorDowntimes.dismissedBy,
      incidentId: statusMonitorDowntimes.incidentId,
      groupDraftId: statusMonitorDowntimes.groupDraftId,
    })
    .from(statusMonitorDowntimes)
    .leftJoin(statusGroupDrafts, withGroupDraft())
    .where(
      and(
        inArray(statusMonitorDowntimes.componentId, componentIds),
        or(isNull(statusMonitorDowntimes.endedAt), gte(statusMonitorDowntimes.endedAt, since))
      )
    )
    .orderBy(desc(statusMonitorDowntimes.startedAt))
}

/** The latest check across a monitor's sources. */
async function readLastChecks(componentIds: StatusComponentId[]) {
  if (componentIds.length === 0) return new Map()
  const rows = await db
    .selectDistinctOn([statusMonitorSourceState.componentId], {
      componentId: statusMonitorSourceState.componentId,
      lastCheckedAt: statusMonitorSourceState.lastCheckedAt,
      lastLatencyMs: statusMonitorSourceState.lastLatencyMs,
      lastError: statusMonitorSourceState.lastError,
    })
    .from(statusMonitorSourceState)
    .where(
      and(
        inArray(statusMonitorSourceState.componentId, componentIds),
        notInArray(statusMonitorSourceState.sourceId, [...PUSH_SOURCE_IDS])
      )
    )
    .orderBy(
      statusMonitorSourceState.componentId,
      sql`${statusMonitorSourceState.lastCheckedAt} DESC NULLS LAST`
    )
  return new Map(rows.map((r) => [r.componentId, r]))
}

async function readStates(componentIds: StatusComponentId[]) {
  if (componentIds.length === 0) return new Map()
  const rows = await db
    .select({
      componentId: statusMonitorState.componentId,
      state: statusMonitorState.state,
      stateChangedAt: statusMonitorState.stateChangedAt,
      lastPingAt: statusMonitorState.lastPingAt,
      lastAlertAt: statusMonitorState.lastAlertAt,
    })
    .from(statusMonitorState)
    .where(inArray(statusMonitorState.componentId, componentIds))
  return new Map(rows.map((r) => [r.componentId, r]))
}

interface HealthInputs {
  rollups: Awaited<ReturnType<typeof readRollups>>
  downtimes: Awaited<ReturnType<typeof readDowntimes>>
  lastChecks: Awaited<ReturnType<typeof readLastChecks>>
  states: Awaited<ReturnType<typeof readStates>>
  firstUpAt: Map<StatusComponentId, Date | null>
  /** The monitors still waiting in each group draft an open downtime is in. */
  draftWaiting: Map<string, MonitorFacts[]>
}

/** Uptime over the window starting at `windowStart`, by the monitor's type. */
function uptimeFor(
  component: HealthComponent,
  inputs: HealthInputs,
  windowStart: number,
  now: number
): number | null {
  const spans = inputs.downtimes.filter((d) => d.componentId === component.id)
  if (isPushType(component.checkType)) {
    return timeUptime(spans, inputs.firstUpAt.get(component.id) ?? null, windowStart, now)
  }
  let checks = 0
  let failures = 0
  for (const [at, counts] of inputs.rollups.get(component.id) ?? []) {
    if (at < hourOf(windowStart)) continue
    checks += counts.checks
    if (!inDismissedDowntime(spans, at, now)) failures += counts.failures
  }
  return checkUptime(checks, failures)
}

function healthOf(component: HealthComponent, inputs: HealthInputs, now: number): MonitorHealth {
  const state = inputs.states.get(component.id)
  const last = inputs.lastChecks.get(component.id)
  const spans = inputs.downtimes.filter((d) => d.componentId === component.id)
  const open = spans.find((d) => d.endedAt === null) ?? null
  const hidden = component.visibility === 'hidden'
  const shown = displayState(component, state?.state ?? null)
  const hours = inputs.rollups.get(component.id)
  const firstHour = hourOf(now) - 23 * HOUR_MS
  const firstUp = inputs.firstUpAt.get(component.id) ?? null
  const hours24h = Array.from({ length: 24 }, (_, i) => {
    const start = firstHour + i * HOUR_MS
    const measured = isPushType(component.checkType)
      ? firstUp !== null && firstUp.getTime() < start + HOUR_MS
      : (hours?.get(start)?.checks ?? 0) > 0
    const down = downMs(spans, start, Math.min(start + HOUR_MS, now)) > 0
    return down ? true : measured ? false : null
  })
  return {
    componentId: component.id,
    state: shown,
    // A Down counts from the downtime's start, the clock the decision card and
    // the incident use, not from when the monitor confirmed it.
    since: toIsoStringOrNull(
      shown === 'paused'
        ? component.pausedAt
        : shown === 'down' && open
          ? open.startedAt
          : (state?.stateChangedAt ?? null)
    ),
    lastCheckedAt: toIsoStringOrNull(last?.lastCheckedAt ?? null),
    lastLatencyMs: last?.lastLatencyMs ?? null,
    lastError: last?.lastError ?? null,
    lastPingAt: toIsoStringOrNull(state?.lastPingAt ?? null),
    lastAlertAt: toIsoStringOrNull(state?.lastAlertAt ?? null),
    openDowntime: open
      ? {
          id: open.id,
          startedAt: toIsoString(open.startedAt),
          state: open.state,
          // A hidden monitor's incident never posts, so it has no deadline and
          // no reason it was held back (one stamped before it was hidden).
          postAt: hidden ? null : toIsoStringOrNull(open.postAt),
          postBlockedReason: hidden
            ? null
            : open.state === 'not_posted'
              ? shownHold(
                  open.postBlockedReason,
                  open.groupDraftId
                    ? (inputs.draftWaiting.get(open.groupDraftId) ?? [])
                    : [component]
                )
              : open.postBlockedReason,
          snoozedUntil: toIsoStringOrNull(open.snoozedUntil),
          rootCause: open.rootCause,
          incidentId: open.incidentId,
        }
      : null,
    uptime24h: uptimeFor(component, inputs, now - DAY_MS, now),
    hours24h,
  }
}

async function readHealthInputs(components: HealthComponent[], since: Date): Promise<HealthInputs> {
  const ids = components.map((c) => c.id)
  const [rollups, downtimes, lastChecks, states] = await Promise.all([
    readRollups(ids, new Date(hourOf(since.getTime()))),
    readDowntimes(ids, since),
    readLastChecks(ids),
    readStates(ids),
  ])
  const draftWaiting = await draftsWaitingMonitors(
    db,
    downtimes.flatMap((d) => (d.groupDraftId && d.endedAt === null ? [d.groupDraftId] : []))
  )
  return {
    rollups,
    downtimes,
    lastChecks,
    states,
    firstUpAt: new Map(components.map((c) => [c.id, c.firstUpAt])),
    draftWaiting,
  }
}

/** The location label checks run from (the first enabled probe source's), and every location. */
async function locations(): Promise<Pick<MonitorHealthList, 'locationLabel' | 'locations'>> {
  const sources = await monitorSourceRegistry().listSources()
  return {
    locationLabel: sources.find((s) => s.enabled && s.kind === 'probe')?.label ?? null,
    locations: locationOptions(sources),
  }
}

/** Every checked monitor's health, the plan's monitor limits and the location label. */
export async function listMonitorHealth(now = new Date()): Promise<MonitorHealthList> {
  const components = await db
    .select({
      id: statusComponents.id,
      checkType: statusComponents.checkType,
      pausedAt: statusComponents.pausedAt,
      firstUpAt: statusComponents.firstUpAt,
      visibility: statusComponents.visibility,
    })
    .from(statusComponents)
    .where(and(ne(statusComponents.checkType, 'manual'), componentReadFilter('team')))
  const [inputs, limits, where] = await Promise.all([
    readHealthInputs(components, new Date(now.getTime() - DAY_MS)),
    getTierLimits(),
    locations(),
  ])
  return {
    monitors: components.map((c) => healthOf(c, inputs, now.getTime())),
    limits: {
      maxMonitors: limits.maxStatusMonitors,
      usedMonitors: components.length,
      minIntervalSeconds: monitorIntervalFloor(limits),
      maxLocations: limits.maxStatusMonitorLocations,
    },
    ...where,
  }
}

/** One checked monitor's page; null when it is manual, deleted or unknown. */
export async function getMonitorDetail(
  id: StatusComponentId,
  now = new Date()
): Promise<MonitorDetail | null> {
  const [component] = await db
    .select({
      id: statusComponents.id,
      checkType: statusComponents.checkType,
      pausedAt: statusComponents.pausedAt,
      firstUpAt: statusComponents.firstUpAt,
      visibility: statusComponents.visibility,
    })
    .from(statusComponents)
    .where(
      and(
        eq(statusComponents.id, id),
        ne(statusComponents.checkType, 'manual'),
        componentReadFilter('team')
      )
    )
  if (!component) return null
  const nowMs = now.getTime()
  const [inputs, locationRows] = await Promise.all([
    readHealthInputs([component], new Date(nowMs - 30 * DAY_MS)),
    monitorLocationRows(component.id, nowMs),
  ])
  const health = healthOf(component, inputs, nowMs)

  const hours = inputs.rollups.get(component.id)
  const firstHour = hourOf(nowMs) - 23 * HOUR_MS
  let latencyCount = 0
  let latencySum = 0
  const series = Array.from({ length: 24 }, (_, i) => {
    const start = firstHour + i * HOUR_MS
    const counts = hours?.get(start)
    latencyCount += counts?.latencyCount ?? 0
    latencySum += counts?.latencySumMs ?? 0
    return {
      hourStart: new Date(start).toISOString(),
      checks: counts?.checks ?? 0,
      failures: counts?.failures ?? 0,
      avgLatencyMs: counts?.latencyCount
        ? Math.round(counts.latencySumMs / counts.latencyCount)
        : null,
    }
  })

  const people = [
    ...new Set(
      inputs.downtimes.flatMap((d) => [d.snoozedBy, d.dismissedBy]).filter((p) => p !== null)
    ),
  ]
  const names = new Map(
    people.length === 0
      ? []
      : (
          await db
            .select({ id: principal.id, name: principal.displayName })
            .from(principal)
            .where(inArray(principal.id, people))
        ).map((p) => [p.id, p.name])
  )

  return {
    health,
    uptime: {
      d1: health.uptime24h,
      d7: uptimeFor(component, inputs, nowMs - 7 * DAY_MS, nowMs),
      d30: uptimeFor(component, inputs, nowMs - 30 * DAY_MS, nowMs),
    },
    avgLatency24h: latencyCount > 0 ? Math.round(latencySum / latencyCount) : null,
    series,
    downtimes: inputs.downtimes.map((d) => ({
      id: d.id,
      startedAt: toIsoString(d.startedAt),
      endedAt: toIsoStringOrNull(d.endedAt),
      endReason: d.endReason,
      state: d.state,
      rootCause: d.rootCause,
      postAt: toIsoStringOrNull(d.postAt),
      snoozedUntil: toIsoStringOrNull(d.snoozedUntil),
      snoozedByName: d.snoozedBy ? (names.get(d.snoozedBy) ?? null) : null,
      dismissedByName: d.dismissedBy ? (names.get(d.dismissedBy) ?? null) : null,
      incidentId: d.incidentId,
    })),
    maskedPingUrl: component.checkType === 'heartbeat' ? `${heartbeatPingUrl('')}••••••••` : null,
    maskedWebhookUrl: component.checkType === 'inbound' ? maskedInboundWebhookUrl() : null,
    locations: locationRows,
  }
}
