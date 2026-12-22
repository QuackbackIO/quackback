/**
 * The admin's reads of status page subscribers: the paged list and its
 * counts, the CSV export, and the people following an open incident. Each
 * shows the address a subscriber is reached at: their account's, else the
 * contact address they confirmed.
 */
import {
  db,
  eq,
  and,
  isNull,
  desc,
  or,
  ilike,
  sql,
  notInArray,
  statusSubscriptions,
  statusIncidentSubscriptions,
  statusIncidents,
  principal,
  user,
} from '@/lib/server/db'
import { earlierRows } from '@/lib/server/pagination'
import { isTypeId, type StatusComponentId, type StatusIncidentSubscriptionId } from '@quackback/ids'
import { realEmail } from '@/lib/shared/anonymous-email'
import { ENDED_INCIDENT_STATUSES } from './status.subscription'
import type {
  StatusSubscriptionAdminRow,
  StatusSubscriptionListResult,
  StatusSubscriptionCounts,
  StatusSubscriptionExportRow,
  StatusIncidentFollowAdminRow,
} from './status.types'

export async function listStatusSubscriptions(params: {
  cursor?: string
  limit?: number
  search?: string
}): Promise<StatusSubscriptionListResult> {
  const { cursor, limit = 20, search } = params
  const conditions = []

  if (cursor && isTypeId(cursor, 'status_sub')) {
    conditions.push(await earlierRows(statusSubscriptions, cursor))
  }

  const term = search?.trim()
  if (term) {
    const pattern = `%${term}%`
    conditions.push(
      or(
        ilike(user.email, pattern),
        ilike(principal.displayName, pattern),
        ilike(principal.contactEmail, pattern)
      )
    )
  }

  const rows = await db
    .select({
      id: statusSubscriptions.id,
      principalId: statusSubscriptions.principalId,
      scope: statusSubscriptions.scope,
      componentIds: statusSubscriptions.componentIds,
      source: statusSubscriptions.source,
      unsubscribedAt: statusSubscriptions.unsubscribedAt,
      createdAt: statusSubscriptions.createdAt,
      displayName: principal.displayName,
      email: user.email,
      contactEmail: principal.contactEmail,
    })
    .from(statusSubscriptions)
    .innerJoin(principal, eq(statusSubscriptions.principalId, principal.id))
    .leftJoin(user, eq(principal.userId, user.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(statusSubscriptions.createdAt), desc(statusSubscriptions.id))
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const items = hasMore ? rows.slice(0, limit) : rows

  const result: StatusSubscriptionAdminRow[] = items.map((r) => ({
    id: r.id,
    principalId: r.principalId,
    displayName: r.displayName,
    email: subscriberEmail(r),
    scope: r.scope,
    componentIds: r.componentIds as StatusComponentId[],
    source: r.source,
    unsubscribedAt: r.unsubscribedAt,
    createdAt: r.createdAt,
  }))

  return {
    items: result,
    nextCursor: hasMore && items.length > 0 ? items[items.length - 1].id : null,
    hasMore,
  }
}

/** The address a subscriber is reached at: their account's, else the contact
 *  address they confirmed. Never a minted placeholder. */
function subscriberEmail(r: { email: string | null; contactEmail: string | null }): string | null {
  return realEmail(r.email) ?? r.contactEmail
}

export async function getStatusSubscriptionCounts(): Promise<StatusSubscriptionCounts> {
  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      active: sql<number>`count(*) FILTER (WHERE ${statusSubscriptions.unsubscribedAt} IS NULL)::int`,
    })
    .from(statusSubscriptions)
  const { total, active } = counts ?? { total: 0, active: 0 }
  return { total, active, unsubscribed: total - active }
}

/** Full unpaginated subscriber set for the admin CSV export — the same
 *  principal + user join the list read uses, minus the cursor/limit window. */
export async function listAllStatusSubscribersForExport(): Promise<StatusSubscriptionExportRow[]> {
  const rows = await db
    .select({
      scope: statusSubscriptions.scope,
      componentIds: statusSubscriptions.componentIds,
      source: statusSubscriptions.source,
      unsubscribedAt: statusSubscriptions.unsubscribedAt,
      createdAt: statusSubscriptions.createdAt,
      displayName: principal.displayName,
      email: user.email,
      contactEmail: principal.contactEmail,
    })
    .from(statusSubscriptions)
    .innerJoin(principal, eq(statusSubscriptions.principalId, principal.id))
    .leftJoin(user, eq(principal.userId, user.id))
    .orderBy(desc(statusSubscriptions.createdAt))

  const follows = await db
    .select({
      source: statusIncidentSubscriptions.source,
      unsubscribedAt: statusIncidentSubscriptions.unsubscribedAt,
      createdAt: statusIncidentSubscriptions.createdAt,
      incidentTitle: statusIncidents.title,
      displayName: principal.displayName,
      email: user.email,
      contactEmail: principal.contactEmail,
    })
    .from(statusIncidentSubscriptions)
    .innerJoin(principal, eq(statusIncidentSubscriptions.principalId, principal.id))
    .innerJoin(statusIncidents, eq(statusIncidentSubscriptions.incidentId, statusIncidents.id))
    .leftJoin(user, eq(principal.userId, user.id))
    .orderBy(desc(statusIncidentSubscriptions.createdAt), desc(statusIncidentSubscriptions.id))

  return [
    ...rows.map((r) => ({
      displayName: r.displayName,
      email: subscriberEmail(r),
      scope: r.scope,
      componentCount: (r.componentIds as StatusComponentId[]).length,
      incidentTitle: null,
      source: r.source,
      createdAt: r.createdAt,
      unsubscribedAt: r.unsubscribedAt,
    })),
    ...follows.map((r) => ({
      displayName: r.displayName,
      email: subscriberEmail(r),
      scope: 'incident' as const,
      componentCount: 0,
      incidentTitle: r.incidentTitle,
      source: r.source,
      createdAt: r.createdAt,
      unsubscribedAt: r.unsubscribedAt,
    })),
  ]
}

/** The newest follows of incidents still open, for the admin's Incident
 *  followers list. Ended incidents' follows take no slot and get no more
 *  emails, so they are left out. */
export async function listOpenIncidentFollows(
  limit = 200,
  cursor?: StatusIncidentSubscriptionId
): Promise<StatusIncidentFollowAdminRow[]> {
  const rows = await db
    .select({
      id: statusIncidentSubscriptions.id,
      principalId: statusIncidentSubscriptions.principalId,
      incidentId: statusIncidentSubscriptions.incidentId,
      incidentTitle: statusIncidents.title,
      source: statusIncidentSubscriptions.source,
      createdAt: statusIncidentSubscriptions.createdAt,
      displayName: principal.displayName,
      email: user.email,
      contactEmail: principal.contactEmail,
    })
    .from(statusIncidentSubscriptions)
    .innerJoin(principal, eq(statusIncidentSubscriptions.principalId, principal.id))
    .innerJoin(statusIncidents, eq(statusIncidentSubscriptions.incidentId, statusIncidents.id))
    .leftJoin(user, eq(principal.userId, user.id))
    .where(
      and(
        await earlierRows(statusIncidentSubscriptions, cursor),
        isNull(statusIncidentSubscriptions.unsubscribedAt),
        isNull(statusIncidents.deletedAt),
        notInArray(statusIncidents.status, [...ENDED_INCIDENT_STATUSES])
      )
    )
    .orderBy(desc(statusIncidentSubscriptions.createdAt), desc(statusIncidentSubscriptions.id))
    .limit(limit)
  return rows.map((r) => ({
    id: r.id,
    principalId: r.principalId,
    incidentId: r.incidentId,
    incidentTitle: r.incidentTitle,
    source: r.source,
    createdAt: r.createdAt,
    displayName: r.displayName,
    email: subscriberEmail(r),
  }))
}
