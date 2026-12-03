/**
 * What the admin Incidents screens read about monitor incidents: the Not
 * posted ones waiting for a decision, History (posted incidents and Not posted
 * downtimes in one newest-first list), one Not posted incident's page and a
 * posted incident's report. Read-only; nothing here takes a lock.
 *
 * - **Hidden monitors** never appear: they have nobody to tell.
 * - **Names** follow the stage: before Post, the monitor's Friendly name;
 *   after Post, the incident's public title.
 * - **Check details** (the request and response sample) are for people who
 *   manage the status page. Everyone else gets the status line only.
 * - **N**, the people a Post would email, is the subscriber pool for the
 *   monitor, and 0 while status emails are switched off.
 */
import type {
  PrincipalId,
  StatusComponentId,
  StatusIncidentId,
  StatusMonitorDowntimeId,
} from '@quackback/ids'
import type { SQL } from 'drizzle-orm'
import {
  and,
  db,
  eq,
  gte,
  inAppNotifications,
  inArray,
  integrationSyncOperations,
  isNotNull,
  isNull,
  notInArray,
  or,
  principal,
  sql,
  statusComponents,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorSourceState,
  type StatusCheckSample,
  type StatusComponentStatus,
  type StatusDowntimeEndReason,
  type StatusDowntimeState,
  type StatusPostBlockedReason,
  type StatusPublishMode,
} from '@/lib/server/db'
import { getStatusSettings } from '@/lib/server/domains/settings/settings.status'
import { componentReadFilter } from '@/lib/server/policy/status'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import { draftBodyOf, draftTitleOf } from './status.monitor-draft'
import { monitorPublicWords } from './status.monitor-words'
import { PUSH_SOURCE_IDS } from './status.monitor-sources'
import { countActiveSubscribersForComponents } from './status.subscription'
import type { StatusIncidentWithDetails } from './status.types'

const DAY_MS = 86_400_000

/** A monitor incident as the team sees it before Post, or after it ended unposted. */
export interface DowntimeSummary {
  id: StatusMonitorDowntimeId
  componentId: StatusComponentId
  /** The monitor's Friendly name. */
  monitorName: string
  /** The name visitors read. */
  publicName: string
  monitorDeleted: boolean
  state: StatusDowntimeState
  startedAt: string
  confirmedAt: string | null
  endedAt: string | null
  endReason: StatusDowntimeEndReason | null
  rootCause: string | null
  postAt: string | null
  postBlockedReason: StatusPostBlockedReason | null
  snoozedUntil: string | null
  snoozedByName: string | null
  dismissedAt: string | null
  dismissedByName: string | null
  incidentId: StatusIncidentId | null
}

/** An ongoing Not posted incident on the Open tab. */
export interface NotPostedIncident extends DowntimeSummary {
  publishMode: StatusPublishMode
  /** The status the monitor shows on the page once posted. */
  downStatus: StatusComponentStatus
  /** How many people a Post would email. */
  subscriberCount: number
}

/**
 * An alert sent about a downtime, for its Activity: to the team in the app
 * (`via: 'team'`, `count` teammates) or to a chat channel (`via` the
 * provider, `count` channels). `alert` is the alert's kind (down, up,
 * posted, ...).
 */
export interface DowntimeAlertSent {
  at: string
  alert: string
  via: string
  count: number
}

/** One Not posted (or ended) monitor incident's page. */
export interface DowntimeIncidentDetail extends NotPostedIncident {
  alerts: DowntimeAlertSent[]
  checkType: string
  draftTitle: string
  draftBody: string
  postedAt: string | null
  postedByName: string | null
  /** Posted by the escalation sweep, not a person. */
  autoPosted: boolean
  lastLatencyMs: number | null
  /** Null for people who don't manage the status page, beyond the status line. */
  sample: StatusCheckSample | null
}

/** A monitor's part in a posted incident, for its report. */
export interface ReportDowntime extends DowntimeSummary {
  alerts: DowntimeAlertSent[]
  checkType: string
  postedAt: string | null
  postedByName: string | null
  autoPosted: boolean
  sample: StatusCheckSample | null
}

// ============================================================================
// Shared reads
// ============================================================================

const downtimeColumns = {
  id: statusMonitorDowntimes.id,
  componentId: statusMonitorDowntimes.componentId,
  state: statusMonitorDowntimes.state,
  startedAt: statusMonitorDowntimes.startedAt,
  confirmedAt: statusMonitorDowntimes.confirmedAt,
  endedAt: statusMonitorDowntimes.endedAt,
  endReason: statusMonitorDowntimes.endReason,
  rootCause: statusMonitorDowntimes.rootCause,
  postAt: statusMonitorDowntimes.postAt,
  postBlockedReason: statusMonitorDowntimes.postBlockedReason,
  snoozedUntil: statusMonitorDowntimes.snoozedUntil,
  snoozedBy: statusMonitorDowntimes.snoozedBy,
  dismissedAt: statusMonitorDowntimes.dismissedAt,
  dismissedBy: statusMonitorDowntimes.dismissedBy,
  incidentId: statusMonitorDowntimes.incidentId,
  postedAt: statusMonitorDowntimes.postedAt,
  postedBy: statusMonitorDowntimes.postedBy,
  draftTitle: statusMonitorDowntimes.draftTitle,
  draftBody: statusMonitorDowntimes.draftBody,
  sample: statusMonitorDowntimes.sample,
  monitorName: statusComponents.name,
  publicNameRaw: statusComponents.publicName,
  monitorDeletedAt: statusComponents.deletedAt,
  publishMode: statusComponents.publishMode,
  downStatus: statusComponents.downStatus,
  checkType: statusComponents.checkType,
}

/**
 * Downtimes with their monitor. Hidden monitors are never read; deleted ones
 * only with `includeDeleted` (History and an incident's own page).
 */
export function selectDowntimes(
  where: SQL | undefined,
  options: { includeDeleted?: boolean } = {}
) {
  return db
    .select(downtimeColumns)
    .from(statusMonitorDowntimes)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
    .where(and(componentReadFilter('public', options), where))
}

type DowntimeRead = Awaited<ReturnType<typeof selectDowntimes>>[number]

/** Display names for the people on these rows. */
export async function namesOf(ids: Array<PrincipalId | null>): Promise<Map<string, string>> {
  const people = [...new Set(ids.filter((p): p is PrincipalId => p !== null))]
  if (people.length === 0) return new Map()
  const rows = await db
    .select({ id: principal.id, name: principal.displayName })
    .from(principal)
    .where(inArray(principal.id, people))
  return new Map(rows.filter((r) => r.name).map((r) => [r.id, r.name as string]))
}

export function summaryOf(row: DowntimeRead, names: Map<string, string>): DowntimeSummary {
  return {
    id: row.id,
    componentId: row.componentId,
    monitorName: row.monitorName,
    publicName: row.publicNameRaw?.trim() || row.monitorName,
    monitorDeleted: row.monitorDeletedAt !== null,
    state: row.state,
    startedAt: toIsoString(row.startedAt),
    confirmedAt: toIsoStringOrNull(row.confirmedAt),
    endedAt: toIsoStringOrNull(row.endedAt),
    endReason: row.endReason,
    rootCause: row.rootCause,
    postAt: toIsoStringOrNull(row.postAt),
    postBlockedReason: row.postBlockedReason,
    snoozedUntil: toIsoStringOrNull(row.snoozedUntil),
    snoozedByName: row.snoozedBy ? (names.get(row.snoozedBy) ?? null) : null,
    dismissedAt: toIsoStringOrNull(row.dismissedAt),
    dismissedByName: row.dismissedBy ? (names.get(row.dismissedBy) ?? null) : null,
    incidentId: row.incidentId,
  }
}

/** The check sample a caller may read: all of it with manage, the status line without. */
export function sampleFor(
  sample: StatusCheckSample | null,
  canManage: boolean
): StatusCheckSample | null {
  if (!sample) return null
  if (canManage) return sample
  return { method: sample.method, url: '', statusLine: sample.statusLine ?? null }
}

/** How many people a Post of this monitor's incident would email. */
async function subscriberCountFor(
  componentIds: StatusComponentId[]
): Promise<Map<StatusComponentId, number>> {
  const out = new Map<StatusComponentId, number>()
  if (componentIds.length === 0) return out
  const { emailsDisabled } = await getStatusSettings()
  for (const id of new Set(componentIds)) {
    out.set(id, emailsDisabled ? 0 : await countActiveSubscribersForComponents([id]))
  }
  return out
}

// ============================================================================
// Open: Not posted incidents waiting for a decision
// ============================================================================

const ongoingNotPosted = and(
  eq(statusMonitorDowntimes.state, 'not_posted'),
  isNull(statusMonitorDowntimes.endedAt)
)

/** Not posted downtimes that ended or were dismissed: History's Not posted rows. */
export const settledNotPosted = and(
  inArray(statusMonitorDowntimes.state, ['not_posted', 'dismissed']),
  or(isNotNull(statusMonitorDowntimes.endedAt), eq(statusMonitorDowntimes.state, 'dismissed'))
)

/**
 * Ongoing Not posted incidents, soonest to post first, and how many were not
 * posted in the last 7 days (recovered or dismissed).
 */
export async function listOpenNotPosted(now = new Date()): Promise<{
  items: NotPostedIncident[]
  notPostedLast7d: number
}> {
  const [rows, [recent]] = await Promise.all([
    selectDowntimes(ongoingNotPosted),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(statusMonitorDowntimes)
      .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
      .where(
        and(
          componentReadFilter('public', { includeDeleted: true }),
          settledNotPosted,
          gte(statusMonitorDowntimes.startedAt, new Date(now.getTime() - 7 * DAY_MS))
        )
      ),
  ])
  const [names, counts] = await Promise.all([
    namesOf(rows.map((r) => r.snoozedBy)),
    subscriberCountFor(rows.map((r) => r.componentId)),
  ])
  const items = rows
    .map((row) => ({
      ...summaryOf(row, names),
      publishMode: row.publishMode,
      downStatus: row.downStatus,
      subscriberCount: counts.get(row.componentId) ?? 0,
    }))
    .sort((a, b) => postOrder(a) - postOrder(b))
  return { items, notPostedLast7d: recent?.count ?? 0 }
}

/** Soonest to post first; ones that never post by themselves last, newest first. */
function postOrder(d: Pick<DowntimeSummary, 'postAt' | 'startedAt'>): number {
  return d.postAt ? Date.parse(d.postAt) : Number.MAX_SAFE_INTEGER - Date.parse(d.startedAt)
}

/** The Incidents menu badge: ongoing Not posted incidents plus open posted ones. */
export async function countIncidentsNeedingAttention(): Promise<number> {
  const [[notPosted], [open]] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(statusMonitorDowntimes)
      .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
      .where(and(componentReadFilter('public'), ongoingNotPosted)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(statusIncidents)
      .where(
        and(
          eq(statusIncidents.kind, 'incident'),
          isNull(statusIncidents.deletedAt),
          isNull(statusIncidents.resolvedAt)
        )
      ),
  ])
  return (notPosted?.count ?? 0) + (open?.count ?? 0)
}

// ============================================================================
// One incident: a Not posted incident's page, a posted incident's report
// ============================================================================

async function lastLatencyOf(componentId: StatusComponentId): Promise<number | null> {
  const [row] = await db
    .select({ ms: statusMonitorSourceState.lastLatencyMs })
    .from(statusMonitorSourceState)
    .where(
      and(
        eq(statusMonitorSourceState.componentId, componentId),
        notInArray(statusMonitorSourceState.sourceId, [...PUSH_SOURCE_IDS])
      )
    )
    .orderBy(sql`${statusMonitorSourceState.lastCheckedAt} DESC NULLS LAST`)
    .limit(1)
  return row?.ms ?? null
}

/** A monitor incident's page by its downtime id; null when it is gone or its monitor is hidden. */
export async function getDowntimeIncident(
  id: StatusMonitorDowntimeId,
  options: { canManage: boolean }
): Promise<DowntimeIncidentDetail | null> {
  const [row] = await selectDowntimes(eq(statusMonitorDowntimes.id, id), {
    includeDeleted: true,
  })
  if (!row) return null
  const [names, counts, lastLatencyMs, words, alerts] = await Promise.all([
    namesOf([row.snoozedBy, row.dismissedBy, row.postedBy]),
    subscriberCountFor([row.componentId]),
    lastLatencyOf(row.componentId),
    monitorPublicWords(),
    alertsSentFor([row.id]),
  ])
  const monitor = { name: row.monitorName, publicName: row.publicNameRaw }
  return {
    ...summaryOf(row, names),
    publishMode: row.publishMode,
    downStatus: row.downStatus,
    subscriberCount: counts.get(row.componentId) ?? 0,
    checkType: row.checkType,
    draftTitle: draftTitleOf(row, monitor, words),
    draftBody: draftBodyOf(row, monitor, words),
    postedAt: toIsoStringOrNull(row.postedAt),
    postedByName: row.postedBy ? (names.get(row.postedBy) ?? null) : null,
    autoPosted: row.postedAt !== null && row.postedBy === null,
    lastLatencyMs,
    sample: sampleFor(row.sample, options.canManage),
    alerts: alerts.get(row.id) ?? [],
  }
}

/**
 * The alerts sent about each downtime, oldest first: one line per alert kind
 * to the team in the app (from the bell rows it rang, which carry the
 * downtime), and one per alert kind and chat provider (from the deliveries
 * the chat hooks recorded on the sync ledger).
 */
export async function alertsSentFor(ids: string[]): Promise<Map<string, DowntimeAlertSent[]>> {
  const out = new Map<string, DowntimeAlertSent[]>()
  if (ids.length === 0) return out
  const n = inAppNotifications
  const downtimeOf = sql<string>`${n.metadata}->'monitorAlert'->>'downtimeId'`
  const kindOf = sql<string>`${n.metadata}->'monitorAlert'->>'kind'`
  const ops = integrationSyncOperations
  const opKind = sql<string>`${ops.result}->>'alert'`
  const [bells, chats] = await Promise.all([
    db
      .select({
        downtimeId: downtimeOf,
        alert: kindOf,
        at: sql<Date | string>`min(${n.createdAt})`,
        count: sql<number>`count(distinct ${n.principalId})::int`,
      })
      .from(n)
      .where(and(eq(n.type, 'status_monitor_alert'), inArray(downtimeOf, ids)))
      .groupBy(downtimeOf, kindOf),
    db
      .select({
        downtimeId: ops.sourceId,
        alert: opKind,
        via: ops.provider,
        at: sql<Date | string>`min(${ops.createdAt})`,
        count: sql<number>`count(distinct ${ops.result}->>'channelId')::int`,
      })
      .from(ops)
      .where(
        and(
          eq(ops.sourceType, 'status_downtime'),
          inArray(ops.sourceId, ids),
          eq(ops.state, 'succeeded'),
          isNotNull(opKind)
        )
      )
      .groupBy(ops.sourceId, opKind, ops.provider),
  ])
  const rows = [
    ...bells.map((b) => ({ ...b, via: 'team' })),
    ...chats.map((c) => ({ ...c, alert: c.alert, via: c.via })),
  ]
  for (const row of rows) {
    if (!row.downtimeId || !row.alert) continue
    const list = out.get(row.downtimeId) ?? []
    list.push({
      at: toIsoString(new Date(row.at)),
      alert: row.alert,
      via: row.via,
      count: Number(row.count),
    })
    out.set(row.downtimeId, list)
  }
  for (const list of out.values()) list.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  return out
}

/**
 * The monitor side of a posted incident's report: each downtime it posted
 * (a reopen adds one), oldest first, and the names of everyone who posted an
 * update. Downtimes of hidden monitors are left out.
 */
export async function getIncidentReportContext(
  incident: Pick<StatusIncidentWithDetails, 'id' | 'updates'>,
  options: { canManage: boolean }
): Promise<{ downtimes: ReportDowntime[]; authorNames: Record<string, string> }> {
  const rows = await selectDowntimes(eq(statusMonitorDowntimes.incidentId, incident.id), {
    includeDeleted: true,
  })
  rows.sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
  const [names, alerts] = await Promise.all([
    namesOf([
      ...rows.flatMap((r) => [r.snoozedBy, r.dismissedBy, r.postedBy]),
      ...incident.updates.map((u) => u.createdBy),
    ]),
    alertsSentFor(rows.map((r) => r.id)),
  ])
  return {
    downtimes: rows.map((row) => ({
      ...summaryOf(row, names),
      checkType: row.checkType,
      postedAt: toIsoStringOrNull(row.postedAt),
      postedByName: row.postedBy ? (names.get(row.postedBy) ?? null) : null,
      autoPosted: row.postedAt !== null && row.postedBy === null,
      sample: sampleFor(row.sample, options.canManage),
      alerts: alerts.get(row.id) ?? [],
    })),
    authorNames: Object.fromEntries(
      incident.updates
        .map((u) => u.createdBy)
        .filter((p): p is PrincipalId => p !== null && names.has(p))
        .map((p) => [p, names.get(p)!])
    ),
  }
}
