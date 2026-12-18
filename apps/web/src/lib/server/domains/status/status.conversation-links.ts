/**
 * Support conversations linked to a status incident, and the one reply the
 * team plans to send them all when it resolves.
 *
 * - **Target.** A link points at a posted incident, or at a monitor's Not
 *   posted incident (its downtime). A downtime that is posted later reads as
 *   the incident it became, so its links and planned reply follow it there
 *   with no copy: an incident's links are its own plus those of the
 *   downtimes it posted.
 * - **One open incident per conversation.** Linking locks the conversation,
 *   then the target, and refuses a second open link. A target that resolves,
 *   ends or is dismissed releases its links.
 * - **Names** follow the stage: before Post the monitor's Friendly
 *   name, after Post the incident's public title. Hidden monitors never
 *   appear.
 * - **The planned reply** is set on the first link, in the workspace's main
 *   language, sent as the teammate who last wrote it. `status.linked-replies.ts`
 *   sends it; `status.conversation-link-writes.ts` links, unlinks and writes
 *   it; `status.incident-links.ts` reads the incident page's list.
 *
 * Refusals come back as values, never thrown.
 */
import type {
  ConversationId,
  PrincipalId,
  StatusIncidentConversationId,
  StatusIncidentId,
  StatusMonitorDowntimeId,
} from '@quackback/ids'
import { isValidTypeId } from '@quackback/ids'
import type { SQL } from 'drizzle-orm'
import {
  and,
  db,
  desc,
  eq,
  ilike,
  isNull,
  or,
  principal,
  sql,
  statusComponents,
  statusIncidentConversations,
  statusIncidents,
  statusMonitorDowntimes,
  type StatusComponentStatus,
  type StatusIncidentImpact,
  type StatusIncidentStatus,
  type StatusLinkReplyState,
  type Transaction,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { escapeLike } from '@/lib/server/db/like'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import { monitorPublicWords } from './status.monitor-words'

/** The longest planned reply, the same bound as a reply typed in the inbox. */
export const MAX_LINKED_REPLY_LENGTH = 10_000

export type LinkTarget = { incidentId: StatusIncidentId } | { downtimeId: StatusMonitorDowntimeId }

/** The target an id names, by its prefix; null for anything else. */
export function parseLinkTarget(id: string): LinkTarget | null {
  if (isValidTypeId(id, 'status_incident')) return { incidentId: id as StatusIncidentId }
  if (isValidTypeId(id, 'status_downtime')) return { downtimeId: id as StatusMonitorDowntimeId }
  return null
}

/** How a target that is no longer open ended. */
export type LinkTargetEnd = 'resolved' | 'recovered' | 'dismissed' | 'ended' | 'deleted'

/** An incident as the inbox shows it. */
export interface LinkTargetSummary {
  /** The id its page opens: the incident once posted, else the Not posted incident. */
  id: string
  posted: boolean
  /** The public title once posted; the monitor's Friendly name before. */
  name: string
  /** Posted: the incident's impact. */
  impact: StatusIncidentImpact | null
  /** Not posted: what the monitor shows on the page if it is posted. */
  downStatus: StatusComponentStatus | null
  /** Posted: the lifecycle step. */
  lifecycle: StatusIncidentStatus | null
  startedAt: string
  postedAt: string | null
  /** Null while open. */
  end: LinkTargetEnd | null
  endedAt: string | null
  linkedCount: number
  reply: { body: string; authorName: string | null }
}

/** A conversation's link, with the incident and this conversation's reply. */
export interface ConversationIncidentLink {
  linkId: StatusIncidentConversationId
  target: LinkTargetSummary
  replyState: StatusLinkReplyState
  repliedAt: string | null
  replyError: string | null
}

export type LinkRefusal =
  | { ok: false; reason: 'not_found' }
  | { ok: false; reason: 'not_open' }
  | { ok: false; reason: 'linked_elsewhere'; name: string }
  | { ok: false; reason: 'already_replied' }
  | { ok: false; reason: 'invalid_reply' }

// ============================================================================
// Open and resolved, in SQL
// ============================================================================

/** An incident row that is still open: a live incident, not resolved. */
const incidentOpen = (incidentId: SQL | typeof statusIncidentConversations.incidentId) => sql`
  EXISTS (SELECT 1 FROM ${statusIncidents} i
          WHERE i.id = ${incidentId} AND i.kind = 'incident'
            AND i.resolved_at IS NULL AND i.deleted_at IS NULL)`

/**
 * A link still waiting on its incident: its reply has not gone out, and its
 * incident is open (the incident is, or its downtime is Not posted and
 * ongoing, or was posted as an incident that is). A link whose reply went out
 * is done, even when the incident reopens: the conversation is free to be
 * linked again.
 */
export const linkIsOpen: SQL = sql`(
  ${statusIncidentConversations.replyState} IN ('pending', 'sending')
  AND (
    ${incidentOpen(statusIncidentConversations.incidentId)}
    OR EXISTS (
      SELECT 1 FROM ${statusMonitorDowntimes} d
      WHERE d.id = ${statusIncidentConversations.downtimeId}
        AND ((d.state = 'not_posted' AND d.ended_at IS NULL)
          OR (d.state = 'posted' AND ${incidentOpen(sql`d.incident_id`)})))
  )
)`

/** Links of an incident: its own, and those of the downtimes it posted. */
export function linksOfIncident(incidentId: StatusIncidentId): SQL {
  return or(
    eq(statusIncidentConversations.incidentId, incidentId),
    sql`${statusIncidentConversations.downtimeId} IN (
      SELECT ${statusMonitorDowntimes.id} FROM ${statusMonitorDowntimes}
      WHERE ${eq(statusMonitorDowntimes.incidentId, incidentId)})`
  )!
}

export function linksOf(target: LinkTarget): SQL {
  return 'incidentId' in target
    ? linksOfIncident(target.incidentId)
    : eq(statusIncidentConversations.downtimeId, target.downtimeId)
}

// ============================================================================
// Reading a target
// ============================================================================

/** The monitor's downtime and its monitor's names, hidden monitors left out. */
export async function readDowntime(
  id: StatusMonitorDowntimeId,
  executor: Transaction | typeof db = db
) {
  const [row] = await executor
    .select({
      id: statusMonitorDowntimes.id,
      state: statusMonitorDowntimes.state,
      startedAt: statusMonitorDowntimes.startedAt,
      endedAt: statusMonitorDowntimes.endedAt,
      endReason: statusMonitorDowntimes.endReason,
      dismissedAt: statusMonitorDowntimes.dismissedAt,
      incidentId: statusMonitorDowntimes.incidentId,
      conversationReply: statusMonitorDowntimes.conversationReply,
      conversationReplyBy: statusMonitorDowntimes.conversationReplyBy,
      monitorName: statusComponents.name,
      downStatus: statusComponents.downStatus,
    })
    .from(statusMonitorDowntimes)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
    .where(
      and(
        eq(statusMonitorDowntimes.id, id),
        componentReadFilter('public', { includeDeleted: true })
      )
    )
  return row ?? null
}

async function readIncident(id: StatusIncidentId, executor: Transaction | typeof db = db) {
  const [row] = await executor
    .select({
      id: statusIncidents.id,
      kind: statusIncidents.kind,
      title: statusIncidents.title,
      status: statusIncidents.status,
      impact: statusIncidents.impact,
      startedAt: statusIncidents.startedAt,
      resolvedAt: statusIncidents.resolvedAt,
      deletedAt: statusIncidents.deletedAt,
      createdAt: statusIncidents.createdAt,
      conversationReply: statusIncidents.conversationReply,
      conversationReplyBy: statusIncidents.conversationReplyBy,
    })
    .from(statusIncidents)
    .where(and(eq(statusIncidents.id, id), eq(statusIncidents.kind, 'incident')))
  return row ?? null
}

/** A downtime that was posted reads as its incident. */
export async function canonicalTarget(target: LinkTarget): Promise<LinkTarget | null> {
  if ('incidentId' in target) return target
  const downtime = await readDowntime(target.downtimeId)
  if (!downtime) return null
  if (downtime.state === 'posted' && downtime.incidentId) {
    return { incidentId: downtime.incidentId }
  }
  return target
}

/**
 * The planned reply of an incident: its own, else the newest one written on a
 * downtime it posted (written before Post).
 */
export async function incidentReply(
  incident: {
    id: StatusIncidentId
    conversationReply: string | null
    conversationReplyBy: PrincipalId | null
  },
  executor: Transaction | typeof db = db
): Promise<{ body: string | null; by: PrincipalId | null }> {
  if (incident.conversationReply) {
    return { body: incident.conversationReply, by: incident.conversationReplyBy }
  }
  const [row] = await executor
    .select({
      body: statusMonitorDowntimes.conversationReply,
      by: statusMonitorDowntimes.conversationReplyBy,
    })
    .from(statusMonitorDowntimes)
    .where(
      and(
        eq(statusMonitorDowntimes.incidentId, incident.id),
        sql`${statusMonitorDowntimes.conversationReply} IS NOT NULL`
      )
    )
    .orderBy(desc(statusMonitorDowntimes.startedAt))
    .limit(1)
  return { body: row?.body ?? null, by: row?.by ?? null }
}

/** The planned reply and its author for a target; the default words when none is written. */
export async function plannedReplyOf(
  target: LinkTarget
): Promise<{ body: string; by: PrincipalId | null } | null> {
  const canonical = await canonicalTarget(target)
  if (!canonical) return null
  let planned: { body: string | null; by: PrincipalId | null }
  if ('incidentId' in canonical) {
    const incident = await readIncident(canonical.incidentId)
    if (!incident) return null
    planned = await incidentReply(incident)
  } else {
    const downtime = await readDowntime(canonical.downtimeId)
    if (!downtime) return null
    planned = { body: downtime.conversationReply, by: downtime.conversationReplyBy }
  }
  return { body: planned.body ?? (await monitorPublicWords()).linkedReply(), by: planned.by }
}

export async function nameOf(id: PrincipalId | null): Promise<string | null> {
  if (!id) return null
  const [row] = await db
    .select({ name: principal.displayName })
    .from(principal)
    .where(eq(principal.id, id))
  return row?.name ?? null
}

async function countLinks(target: LinkTarget): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(statusIncidentConversations)
    .where(linksOf(target))
  return row?.count ?? 0
}

/** The incident a link target names, as the inbox shows it; null when gone or hidden. */
export async function summarizeTarget(target: LinkTarget): Promise<LinkTargetSummary | null> {
  const canonical = await canonicalTarget(target)
  if (!canonical) return null
  if ('incidentId' in canonical) {
    const incident = await readIncident(canonical.incidentId)
    if (!incident) return null
    const [reply, linkedCount] = await Promise.all([incidentReply(incident), countLinks(canonical)])
    return {
      id: incident.id,
      posted: true,
      name: incident.title,
      impact: incident.impact,
      downStatus: null,
      lifecycle: incident.status as StatusIncidentStatus,
      startedAt: toIsoString(incident.startedAt),
      postedAt: toIsoString(incident.createdAt),
      end: incident.deletedAt ? 'deleted' : incident.resolvedAt ? 'resolved' : null,
      endedAt: toIsoStringOrNull(incident.deletedAt ?? incident.resolvedAt),
      linkedCount,
      reply: {
        body: reply.body ?? (await monitorPublicWords()).linkedReply(),
        authorName: await nameOf(reply.by),
      },
    }
  }
  const downtime = await readDowntime(canonical.downtimeId)
  if (!downtime) return null
  const linkedCount = await countLinks(canonical)
  const end: LinkTargetEnd | null =
    downtime.state === 'dismissed'
      ? 'dismissed'
      : downtime.endedAt === null
        ? null
        : downtime.endReason === 'recovered'
          ? 'recovered'
          : 'ended'
  return {
    id: downtime.id,
    posted: false,
    name: downtime.monitorName,
    impact: null,
    downStatus: downtime.downStatus,
    lifecycle: null,
    startedAt: toIsoString(downtime.startedAt),
    postedAt: null,
    end,
    endedAt: toIsoStringOrNull(downtime.dismissedAt ?? downtime.endedAt),
    linkedCount,
    reply: {
      body: downtime.conversationReply ?? (await monitorPublicWords()).linkedReply(),
      authorName: await nameOf(downtime.conversationReplyBy),
    },
  }
}

// ============================================================================
// The inbox: a conversation's link, and finding an incident to link
// ============================================================================

export function targetOfRow(row: {
  incidentId: StatusIncidentId | null
  downtimeId: StatusMonitorDowntimeId | null
}): LinkTarget | null {
  if (row.incidentId) return { incidentId: row.incidentId }
  if (row.downtimeId) return { downtimeId: row.downtimeId }
  return null
}

/**
 * The conversation's open link, or else its newest one (so the sidebar can
 * say the reply went out); null when it was never linked, or only to
 * incidents the team can no longer see.
 */
export async function getConversationIncidentLink(
  conversationId: ConversationId
): Promise<ConversationIncidentLink | null> {
  const rows = await db
    .select({
      id: statusIncidentConversations.id,
      incidentId: statusIncidentConversations.incidentId,
      downtimeId: statusIncidentConversations.downtimeId,
      replyState: statusIncidentConversations.replyState,
      repliedAt: statusIncidentConversations.repliedAt,
      replyError: statusIncidentConversations.replyError,
      open: sql<boolean>`${linkIsOpen}`,
    })
    .from(statusIncidentConversations)
    .where(eq(statusIncidentConversations.conversationId, conversationId))
    .orderBy(desc(statusIncidentConversations.createdAt))
  const ordered = [...rows.filter((r) => r.open), ...rows.filter((r) => !r.open)]
  for (const row of ordered) {
    const target = targetOfRow(row)
    const summary = target ? await summarizeTarget(target) : null
    if (!summary) continue
    return {
      linkId: row.id,
      target: summary,
      replyState: row.replyState,
      repliedAt: toIsoStringOrNull(row.repliedAt),
      replyError: row.replyError,
    }
  }
  return null
}

/** An open incident the inbox can link to. */
export interface LinkableIncident {
  id: string
  posted: boolean
  name: string
  impact: StatusIncidentImpact | null
  downStatus: StatusComponentStatus | null
  lifecycle: StatusIncidentStatus | null
  startedAt: string
}

const SEARCH_LIMIT = 20

/**
 * Open incidents to link a conversation to, newest first: posted ones by
 * public title, and ongoing Not posted ones by the monitor's Friendly name or
 * Name on status page. Hidden monitors never appear.
 */
export async function searchLinkableIncidents(query: string): Promise<LinkableIncident[]> {
  const term = query.trim()
  const like = term ? `%${escapeLike(term)}%` : null
  const [posted, notPosted] = await Promise.all([
    db
      .select({
        id: statusIncidents.id,
        title: statusIncidents.title,
        impact: statusIncidents.impact,
        status: statusIncidents.status,
        startedAt: statusIncidents.startedAt,
      })
      .from(statusIncidents)
      .where(
        and(
          eq(statusIncidents.kind, 'incident'),
          isNull(statusIncidents.resolvedAt),
          isNull(statusIncidents.deletedAt),
          like ? ilike(statusIncidents.title, like) : undefined
        )
      )
      .orderBy(desc(statusIncidents.startedAt))
      .limit(SEARCH_LIMIT),
    db
      .select({
        id: statusMonitorDowntimes.id,
        name: statusComponents.name,
        downStatus: statusComponents.downStatus,
        startedAt: statusMonitorDowntimes.startedAt,
      })
      .from(statusMonitorDowntimes)
      .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
      .where(
        and(
          componentReadFilter('public'),
          eq(statusMonitorDowntimes.state, 'not_posted'),
          isNull(statusMonitorDowntimes.endedAt),
          like
            ? or(ilike(statusComponents.name, like), ilike(statusComponents.publicName, like))
            : undefined
        )
      )
      .orderBy(desc(statusMonitorDowntimes.startedAt))
      .limit(SEARCH_LIMIT),
  ])
  const items: LinkableIncident[] = [
    ...posted.map((r) => ({
      id: r.id,
      posted: true,
      name: r.title,
      impact: r.impact,
      downStatus: null,
      lifecycle: r.status as StatusIncidentStatus,
      startedAt: toIsoString(r.startedAt),
    })),
    ...notPosted.map((r) => ({
      id: r.id,
      posted: false,
      name: r.name,
      impact: null,
      downStatus: r.downStatus,
      lifecycle: null,
      startedAt: toIsoString(r.startedAt),
    })),
  ]
  return items
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .slice(0, SEARCH_LIMIT)
}
