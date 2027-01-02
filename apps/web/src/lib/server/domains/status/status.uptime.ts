/**
 * The daily uptime series behind the status page's bars, for components the
 * caller already filtered for visibility (`getUptimeSeries`).
 *
 * - **Checked monitors** are measured: each day is the share of the
 *   time the monitor was checked that no downtime covers. Checked time is the
 *   hours with checks in the rollups (any location), so a paused stretch,
 *   which has no checks, is left out; the stretch since the last flush, which
 *   the rollups don't hold yet, counts while the monitor runs. A Heartbeat
 *   monitor has no rollups: its checked time runs from its first Up since it
 *   was set up, last changed or resumed; before that its days have no data.
 *   Posted maintenance windows and the current pause are excluded.
 *   Publicly only a posted downtime or one that ended in a recovery counts
 *   (`readDowntimes`). The colour is the monitor's "When down, show as"
 *   status on a day a downtime touched.
 * - **Manual monitors** are derived from their status events
 *   (`deriveUptimeDays`) and the past incidents and maintenance logged on
 *   them (`withLoggedPast`).
 *
 * Each day also counts the posted incidents open on it, and each series
 * carries its uptime over the last 24 hours and the last 7, 30 and 90 days,
 * and the time measured in each (null past the window read). All components are read together: a fixed
 * handful of queries, whatever their number.
 */
import {
  and,
  asc,
  db,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  sql,
  statusComponentEvents,
  statusComponents,
  statusIncidentComponents,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorRollups,
} from '@/lib/server/db'
import type { StatusComponentId } from '@quackback/ids'
import { deriveUptimeDays, statusSegments, UPTIME_STATUSES, withLoggedPast } from './status.calc'
import {
  DAY_MS,
  HOUR_MS,
  hourMaskSpans,
  measureRange,
  measuredSpans,
  measuredUptimeDays,
  uptimePct,
  windowStartMs,
  type DownSpan,
  type MeasuredTimeline,
  type RangeMeasure,
  type Span,
} from './status.uptime-measured'
import type { UptimeDay, UptimeSeries } from './status.types'

type ComponentRow = typeof statusComponents.$inferSelect
export type UptimeComponent = Pick<
  ComponentRow,
  'id' | 'checkType' | 'downStatus' | 'pausedAt' | 'firstUpAt' | 'createdAt'
>

/**
 * How far back the stretch the rollups don't hold yet can reach: a flush
 * runs at most an hour apart, and the open hour is partial.
 */
const UNFLUSHED_MS = 2 * HOUR_MS
/** Every hour of a day, as a rollup hour mask. */
const WHOLE_DAY_MASK = 0xffffff

const RANGE_DAYS = { d7: 7, d30: 30, d90: 90 } as const

const isChecked = (c: UptimeComponent) => c.checkType !== 'manual'

/** Rollup hours with checks, from any location, as one 24-bit mask per UTC day. */
async function readCheckedHours(ids: StatusComponentId[], from: Date) {
  if (ids.length === 0) return []
  const day = sql<string>`to_char(${statusMonitorRollups.bucketStart} at time zone 'UTC', 'YYYY-MM-DD')`
  return db
    .select({
      componentId: statusMonitorRollups.componentId,
      day,
      mask: sql<number>`bit_or(case when ${statusMonitorRollups.granularity} = 'day' then ${WHOLE_DAY_MASK} else 1 << extract(hour from ${statusMonitorRollups.bucketStart} at time zone 'UTC')::int end)::int`,
    })
    .from(statusMonitorRollups)
    .where(
      and(
        inArray(statusMonitorRollups.componentId, ids),
        gte(statusMonitorRollups.bucketStart, from),
        gt(statusMonitorRollups.checks, 0)
      )
    )
    .groupBy(statusMonitorRollups.componentId, day)
}

/**
 * A downtime visitors may see in the page's history: posted, or Not posted
 * and ended because the monitor came back Up (measured, though nobody posted
 * it). Never one dismissed as Not an outage, still open and Not posted, or
 * closed unposted because its check was edited or it was paused or deleted.
 */
export function countsPublicly() {
  return or(
    eq(statusMonitorDowntimes.state, 'posted'),
    and(
      eq(statusMonitorDowntimes.state, 'not_posted'),
      eq(statusMonitorDowntimes.endReason, 'recovered')
    )
  )!
}

/**
 * Downtimes in the window that count. On the public page, only what visitors
 * were told or what was measured: a posted one (as it runs), or one that
 * ended because the monitor came back Up. Never one dismissed as Not an
 * outage, one still open and Not posted (the team has not told visitors
 * yet), or one closed unposted because its check was edited or it was
 * paused or deleted (never shown to be an outage). The admin's own strips
 * (`team`) count every one not dismissed that ended, and open ones once
 * posted.
 */
async function readDowntimes(ids: StatusComponentId[], from: Date, audience: 'public' | 'team') {
  if (ids.length === 0) return []
  return db
    .select({
      componentId: statusMonitorDowntimes.componentId,
      startedAt: statusMonitorDowntimes.startedAt,
      endedAt: statusMonitorDowntimes.endedAt,
    })
    .from(statusMonitorDowntimes)
    .where(
      and(
        inArray(statusMonitorDowntimes.componentId, ids),
        or(isNull(statusMonitorDowntimes.endedAt), gt(statusMonitorDowntimes.endedAt, from)),
        audience === 'public'
          ? countsPublicly()
          : and(
              ne(statusMonitorDowntimes.state, 'dismissed'),
              or(
                isNotNull(statusMonitorDowntimes.endedAt),
                eq(statusMonitorDowntimes.state, 'posted')
              )
            )
      )
    )
}

/**
 * Posted incidents and maintenance windows that ran, on these components, open
 * at some point in the window. A scheduled window that has not started never
 * ran, so it excludes nothing.
 */
async function readIncidentSpans(ids: StatusComponentId[], from: Date, now: Date) {
  return db
    .select({
      componentId: statusIncidentComponents.componentId,
      componentStatus: statusIncidentComponents.componentStatus,
      kind: statusIncidents.kind,
      backfilled: statusIncidents.backfilled,
      startedAt: statusIncidents.startedAt,
      resolvedAt: statusIncidents.resolvedAt,
    })
    .from(statusIncidentComponents)
    .innerJoin(statusIncidents, eq(statusIncidentComponents.incidentId, statusIncidents.id))
    .where(
      and(
        inArray(statusIncidentComponents.componentId, ids),
        isNull(statusIncidents.deletedAt),
        lte(statusIncidents.startedAt, now),
        or(isNull(statusIncidents.resolvedAt), gt(statusIncidents.resolvedAt, from)),
        or(
          eq(statusIncidents.kind, 'incident'),
          inArray(statusIncidents.status, ['in_progress', 'verifying', 'completed'])
        )
      )
    )
}

async function readEvents(ids: StatusComponentId[], now: Date) {
  if (ids.length === 0) return []
  return db
    .select({
      componentId: statusComponentEvents.componentId,
      status: statusComponentEvents.status,
      createdAt: statusComponentEvents.createdAt,
    })
    .from(statusComponentEvents)
    .where(
      and(
        inArray(statusComponentEvents.componentId, ids),
        lte(statusComponentEvents.createdAt, now)
      )
    )
    .orderBy(asc(statusComponentEvents.createdAt))
}

function groupBy<T extends { componentId: StatusComponentId }>(rows: T[]) {
  const map = new Map<StatusComponentId, T[]>()
  for (const row of rows) {
    const list = map.get(row.componentId) ?? []
    list.push(row)
    map.set(row.componentId, list)
  }
  return map
}

/** A checked monitor's timeline over `[from, now)`. */
export function checkedTimeline(
  component: UptimeComponent,
  inputs: {
    hourMasks: Array<{ day: string; mask: number }>
    downtimes: Array<{ startedAt: Date; endedAt: Date | null }>
    maintenance: Span[]
  },
  from: number,
  now: number
): MeasuredTimeline {
  const down: DownSpan[] = inputs.downtimes.map((d) => ({
    start: d.startedAt.getTime(),
    end: d.endedAt?.getTime() ?? now,
    status: component.downStatus,
  }))
  const created = component.createdAt.getTime()
  const checked: Span[] = []
  // Push-checked monitors have no check counts: checked since first Up.
  if (component.checkType === 'heartbeat' || component.checkType === 'inbound') {
    if (component.firstUpAt) checked.push({ start: component.firstUpAt.getTime(), end: now })
  } else {
    for (const { day, mask } of inputs.hourMasks) {
      checked.push(...hourMaskSpans(Date.parse(`${day}T00:00:00Z`), mask))
    }
    // Running, and up or down at least once: checked since the last flush.
    if (!component.pausedAt && (component.firstUpAt || down.some((d) => d.end === now))) {
      checked.push({ start: Math.max(now - UNFLUSHED_MS, created), end: now })
    }
  }
  const excluded = [...inputs.maintenance]
  if (component.pausedAt) excluded.push({ start: component.pausedAt.getTime(), end: now })
  return {
    checked: checked.map((s) => ({ start: Math.max(s.start, from), end: Math.min(s.end, now) })),
    excluded,
    down,
  }
}

/** A manual monitor's derived status, as a timeline: every non-uptime status is down. */
function manualTimeline(
  events: Array<{ status: ComponentRow['status']; createdAt: Date }>,
  from: number,
  now: number
): MeasuredTimeline {
  const segments = statusSegments(events, 'operational', from, now)
  return {
    checked: [{ start: from, end: now }],
    excluded: [],
    down: segments
      .filter((s) => !UPTIME_STATUSES.has(s.status))
      .map((s) => ({ start: s.start, end: s.end, status: s.status })),
  }
}

function ranges(
  timeline: MeasuredTimeline,
  windowDays: number,
  now: Date
): Pick<UptimeSeries, 'uptime' | 'measuredMs'> {
  const measured = measuredSpans(timeline)
  const nowMs = now.getTime()
  const over = (from: number) => measureRange(measured, timeline.down, from, nowMs)
  const days = (n: number) => (n <= windowDays ? over(windowStartMs(n, now)) : null)
  const h24 = over(nowMs - DAY_MS)
  const d7 = days(RANGE_DAYS.d7)
  const d30 = days(RANGE_DAYS.d30)
  const d90 = days(RANGE_DAYS.d90)
  const pct = (r: RangeMeasure | null) => (r ? uptimePct(r) : null)
  const ms = (r: RangeMeasure | null) => (r ? r.measuredMs : null)
  return {
    uptime: { h24: pct(h24), d7: pct(d7), d30: pct(d30), d90: pct(d90) },
    measuredMs: { h24: ms(h24), d7: ms(d7), d30: ms(d30), d90: ms(d90) },
  }
}

/** How many incident spans each day of `days` overlaps. */
function countIncidents(days: UptimeDay[], incidents: Span[]): UptimeDay[] {
  if (incidents.length === 0) return days
  return days.map((day) => {
    const start = Date.parse(`${day.date}T00:00:00Z`)
    const end = start + DAY_MS
    return { ...day, incidents: incidents.filter((i) => i.start < end && i.end > start).length }
  })
}

export async function readUptimeSeries(
  components: UptimeComponent[],
  windowDays: number,
  now: Date,
  audience: 'public' | 'team' = 'public'
): Promise<UptimeSeries[]> {
  if (components.length === 0) return []
  const nowMs = now.getTime()
  const from = windowStartMs(windowDays, now)
  const fromDate = new Date(from)
  const checkedIds = components.filter(isChecked).map((c) => c.id)
  const manualIds = components.filter((c) => !isChecked(c)).map((c) => c.id)

  const [hourMasks, downtimes, incidentRows, events] = await Promise.all([
    readCheckedHours(checkedIds, fromDate),
    readDowntimes(checkedIds, fromDate, audience),
    readIncidentSpans(
      components.map((c) => c.id),
      fromDate,
      now
    ),
    readEvents(manualIds, now),
  ])
  const masksBy = groupBy(hourMasks)
  const downtimesBy = groupBy(downtimes)
  const incidentsBy = groupBy(incidentRows)
  const eventsBy = groupBy(events)

  return components.map((c) => {
    const rows = (incidentsBy.get(c.id) ?? []).map((r) => ({
      ...r,
      start: r.startedAt.getTime(),
      end: r.resolvedAt?.getTime() ?? nowMs,
    }))
    const spansOf = (kind: 'incident' | 'maintenance') => rows.filter((r) => r.kind === kind)
    const incidents = spansOf('incident')

    if (!isChecked(c)) {
      const logged = rows
        .filter((r) => r.backfilled)
        .map(({ start, end, componentStatus }) => ({ start, end, status: componentStatus }))
      const list = withLoggedPast(eventsBy.get(c.id) ?? [], logged, 'operational')
      return {
        componentId: c.id,
        // No event before the window start reads as 'operational' (the
        // schema's default), as for a component with no history at all.
        days: countIncidents(deriveUptimeDays(list, 'operational', windowDays, now), incidents),
        ...ranges(manualTimeline(list, from, nowMs), windowDays, now),
      }
    }
    const timeline = checkedTimeline(
      c,
      {
        hourMasks: masksBy.get(c.id) ?? [],
        downtimes: downtimesBy.get(c.id) ?? [],
        maintenance: spansOf('maintenance'),
      },
      from,
      nowMs
    )
    return {
      componentId: c.id,
      days: countIncidents(measuredUptimeDays(timeline, windowDays, now), incidents),
      ...ranges(timeline, windowDays, now),
    }
  })
}
