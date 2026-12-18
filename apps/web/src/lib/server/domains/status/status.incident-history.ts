/**
 * History on the admin Incidents screens: posted incidents and Not posted
 * downtimes (recovered or dismissed) in one list, newest first, one page at
 * a time. Both arms sort on when the incident started, to the millisecond;
 * the cursor carries that moment, the arm and the id, so a page boundary
 * between rows that started together neither repeats nor skips one.
 */
import type { SQL } from 'drizzle-orm'
import type { StatusIncidentId, StatusMonitorDowntimeId } from '@quackback/ids'
import {
  and,
  db,
  desc,
  eq,
  gte,
  ilike,
  inArray,
  isNull,
  lt,
  lte,
  or,
  sql,
  statusComponents,
  statusIncidents,
  statusMonitorDowntimes,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import {
  namesOf,
  selectDowntimes,
  settledNotPosted,
  summaryOf,
  type DowntimeSummary,
} from './status.incident-admin'
import { findStatusIncidentById } from './status.service'
import type { StatusIncidentWithDetails } from './status.types'

// ============================================================================
// History: posted incidents and Not posted downtimes, newest first
// ============================================================================

export type HistoryFilter = 'all' | 'posted' | 'not_posted'

export interface HistoryParams {
  filter?: HistoryFilter
  search?: string
  /** Started at or after. */
  from?: Date
  /** Started at or before. */
  to?: Date
  cursor?: string
  limit?: number
}

/** An incident with its times as ISO strings, the shape the admin lists read. */
export function incidentToWire(incident: StatusIncidentWithDetails) {
  return {
    ...incident,
    scheduledStartAt: toIsoStringOrNull(incident.scheduledStartAt),
    scheduledEndAt: toIsoStringOrNull(incident.scheduledEndAt),
    startedAt: toIsoString(incident.startedAt),
    resolvedAt: toIsoStringOrNull(incident.resolvedAt),
    notifiedAt: toIsoStringOrNull(incident.notifiedAt),
    createdAt: toIsoString(incident.createdAt),
    updatedAt: toIsoString(incident.updatedAt),
    updates: incident.updates.map((u) => ({
      ...u,
      notifiedAt: toIsoStringOrNull(u.notifiedAt),
      createdAt: toIsoString(u.createdAt),
    })),
  }
}

export type HistoryItem =
  | { type: 'incident'; sortAt: string; incident: ReturnType<typeof incidentToWire> }
  | { type: 'downtime'; sortAt: string; downtime: DowntimeSummary }

/**
 * The page key: when it started (to the millisecond), then the arm, then the
 * id. At the same moment an incident sorts before a downtime.
 */
interface HistoryCursor {
  at: Date
  type: 'incident' | 'downtime'
  id: string
}

export function encodeHistoryCursor(c: HistoryCursor): string {
  return `${c.at.getTime()}~${c.type}~${c.id}`
}

export function decodeHistoryCursor(raw: string | undefined): HistoryCursor | null {
  if (!raw) return null
  const [ms, type, id] = raw.split('~')
  const at = new Date(Number(ms))
  if (Number.isNaN(at.getTime()) || !id || (type !== 'incident' && type !== 'downtime')) {
    return null
  }
  return { at, type, id }
}

/** Newest first across both arms: later start, then incident before downtime, then higher id. */
export function compareHistory(
  a: { at: number; type: 'incident' | 'downtime'; id: string },
  b: { at: number; type: 'incident' | 'downtime'; id: string }
): number {
  if (a.at !== b.at) return b.at - a.at
  if (a.type !== b.type) return a.type === 'incident' ? -1 : 1
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0
}

type StartedAtColumn = typeof statusIncidents.startedAt | typeof statusMonitorDowntimes.startedAt

const msOf = (col: StartedAtColumn) => sql<string>`date_trunc('milliseconds', ${col})`

/** Rows after the cursor in one arm's order: (start desc, id desc). */
function afterCursor(
  type: 'incident' | 'downtime',
  startedAt: StartedAtColumn,
  idCol: typeof statusIncidents.id | typeof statusMonitorDowntimes.id,
  cursor: HistoryCursor | null
): SQL | undefined {
  if (!cursor) return undefined
  const at = msOf(startedAt)
  const earlier = sql`${at} < ${cursor.at.toISOString()}::timestamptz`
  const sameMoment = sql`${at} = ${cursor.at.toISOString()}::timestamptz`
  if (cursor.type === type) {
    return or(earlier, and(sameMoment, lt(idCol as never, cursor.id as never)))
  }
  // Incidents at the cursor's moment come before its downtimes: after an
  // incident cursor every downtime at that moment is still ahead, after a
  // downtime cursor no incident at that moment is.
  return type === 'downtime' ? or(earlier, sameMoment) : earlier
}

function inRange(col: StartedAtColumn, from?: Date, to?: Date) {
  return [from ? gte(col, from) : undefined, to ? lte(col, to) : undefined]
}

async function historyIncidents(params: HistoryParams, cursor: HistoryCursor | null, n: number) {
  const term = params.search?.trim()
  const pattern = term ? `%${term}%` : null
  const rows = await db
    .select({ id: statusIncidents.id, at: msOf(statusIncidents.startedAt) })
    .from(statusIncidents)
    .where(
      and(
        eq(statusIncidents.kind, 'incident'),
        isNull(statusIncidents.deletedAt),
        ...inRange(statusIncidents.startedAt, params.from, params.to),
        pattern
          ? or(
              ilike(statusIncidents.title, pattern),
              sql`EXISTS (
                SELECT 1 FROM status_incident_updates siu
                WHERE siu.incident_id = ${statusIncidents.id} AND siu.body ILIKE ${pattern}
              )`
            )
          : undefined,
        afterCursor('incident', statusIncidents.startedAt, statusIncidents.id, cursor)
      )
    )
    .orderBy(desc(msOf(statusIncidents.startedAt)), desc(statusIncidents.id))
    .limit(n)
  return rows.map((r) => ({ type: 'incident' as const, id: r.id, at: new Date(r.at).getTime() }))
}

async function historyDowntimes(params: HistoryParams, cursor: HistoryCursor | null, n: number) {
  const term = params.search?.trim()
  const pattern = term ? `%${term}%` : null
  const rows = await db
    .select({ id: statusMonitorDowntimes.id, at: msOf(statusMonitorDowntimes.startedAt) })
    .from(statusMonitorDowntimes)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
    .where(
      and(
        componentReadFilter('public', { includeDeleted: true }),
        settledNotPosted,
        ...inRange(statusMonitorDowntimes.startedAt, params.from, params.to),
        pattern
          ? or(
              ilike(statusComponents.name, pattern),
              ilike(statusComponents.publicName, pattern),
              ilike(statusMonitorDowntimes.rootCause, pattern),
              ilike(statusMonitorDowntimes.draftTitle, pattern)
            )
          : undefined,
        afterCursor('downtime', statusMonitorDowntimes.startedAt, statusMonitorDowntimes.id, cursor)
      )
    )
    .orderBy(desc(msOf(statusMonitorDowntimes.startedAt)), desc(statusMonitorDowntimes.id))
    .limit(n)
  return rows.map((r) => ({ type: 'downtime' as const, id: r.id, at: new Date(r.at).getTime() }))
}

/** History, newest first, one page at a time. */
export async function listIncidentHistory(params: HistoryParams): Promise<{
  items: HistoryItem[]
  nextCursor: string | null
  hasMore: boolean
}> {
  const limit = params.limit ?? 25
  const filter = params.filter ?? 'all'
  const cursor = decodeHistoryCursor(params.cursor)
  const [incidents, downtimes] = await Promise.all([
    filter === 'not_posted' ? [] : historyIncidents(params, cursor, limit + 1),
    filter === 'posted' ? [] : historyDowntimes(params, cursor, limit + 1),
  ])
  const merged = [...incidents, ...downtimes].sort(compareHistory)
  const page = merged.slice(0, limit)
  const hasMore = merged.length > limit

  const downtimeIds = page.filter((p) => p.type === 'downtime').map((p) => p.id)
  const [incidentRows, downtimeRows] = await Promise.all([
    Promise.all(
      page
        .filter((p) => p.type === 'incident')
        .map((p) => findStatusIncidentById(p.id as StatusIncidentId))
    ),
    downtimeIds.length
      ? selectDowntimes(
          inArray(statusMonitorDowntimes.id, downtimeIds as StatusMonitorDowntimeId[]),
          { includeDeleted: true }
        )
      : Promise.resolve([]),
  ])
  const names = await namesOf(downtimeRows.flatMap((r) => [r.snoozedBy, r.dismissedBy]))
  const incidentById = new Map(
    incidentRows.filter((i): i is StatusIncidentWithDetails => i !== null).map((i) => [i.id, i])
  )
  const downtimeById = new Map(downtimeRows.map((r) => [r.id as string, summaryOf(r, names)]))

  const items: HistoryItem[] = []
  for (const p of page) {
    const sortAt = new Date(p.at).toISOString()
    if (p.type === 'incident') {
      const incident = incidentById.get(p.id as StatusIncidentId)
      if (incident) items.push({ type: 'incident', sortAt, incident: incidentToWire(incident) })
    } else {
      const downtime = downtimeById.get(p.id)
      if (downtime) items.push({ type: 'downtime', sortAt, downtime })
    }
  }
  const last = page[page.length - 1]
  return {
    items,
    hasMore,
    nextCursor:
      hasMore && last
        ? encodeHistoryCursor({ at: new Date(last.at), type: last.type, id: last.id })
        : null,
  }
}
