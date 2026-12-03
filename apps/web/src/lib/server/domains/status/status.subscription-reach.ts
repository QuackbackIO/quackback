/**
 * Who a status incident reaches: the active page-wide subscriptions, those
 * that chose an affected service, and the people following the incident.
 * The base pool `getStatusSubscriberTargets` (events/targets.ts) gates further
 * by portal access, audience and visibility.
 */
import {
  db,
  eq,
  and,
  isNull,
  or,
  sql,
  statusSubscriptions,
  statusIncidentSubscriptions,
} from '@/lib/server/db'
import type { PrincipalId, StatusComponentId, StatusIncidentId } from '@quackback/ids'
import type { StatusSubscriptionScope } from './status.types'

/** Count-only variant of `getActiveSubscribersForComponents` — same pool,
 *  without materializing every principal id (the editor's "emailed ~N"
 *  marker only needs the number). With `incidentId`, the people following
 *  that incident are counted too, each person once. */
export async function countActiveSubscribersForComponents(
  affectedComponentIds: StatusComponentId[],
  incidentId?: StatusIncidentId
): Promise<number> {
  if (incidentId) {
    const rows = await getActiveSubscriptionsForComponents(affectedComponentIds, incidentId)
    return new Set(rows.map((r) => String(r.principalId))).size
  }
  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(statusSubscriptions)
    .where(activePageSubscriptionFor(affectedComponentIds))
  return row?.count ?? 0
}

/** Active page or service subscriptions an incident on these components
 *  reaches: every page-wide one, and each one that chose an affected service. */
function activePageSubscriptionFor(affectedComponentIds: StatusComponentId[]) {
  const reached =
    affectedComponentIds.length === 0
      ? eq(statusSubscriptions.scope, 'page')
      : or(
          eq(statusSubscriptions.scope, 'page'),
          and(
            eq(statusSubscriptions.scope, 'components'),
            sql`EXISTS (
              SELECT 1 FROM jsonb_array_elements_text(${statusSubscriptions.componentIds}) cid
              WHERE cid = ANY(ARRAY[${sql.join(
                affectedComponentIds.map((id) => sql`${id}`),
                sql`, `
              )}]::text[])
            )`
          )
        )
  return and(isNull(statusSubscriptions.unsubscribedAt), reached)
}

/** Principals actively subscribed to the whole page or to at least one of
 *  `affectedComponentIds` — the base pool events/targets.ts's
 *  `getStatusSubscriberTargets` should further gate by audience visibility. */
export async function getActiveSubscribersForComponents(
  affectedComponentIds: StatusComponentId[]
): Promise<PrincipalId[]> {
  const rows = await getActiveSubscriptionsForComponents(affectedComponentIds)
  return rows.map((r) => r.principalId)
}

/** One subscription an incident reaches, with what it follows: the whole
 *  page, the components it chose, or this incident (`incident`). */
export interface ActiveStatusSubscription {
  principalId: PrincipalId
  scope: StatusSubscriptionScope | 'incident'
  componentIds: string[]
}

/** The active subscriptions an incident affecting these components reaches.
 *  With `incidentId`, the people following that incident are included; a
 *  person can appear more than once (a page subscription and a follow). */
export async function getActiveSubscriptionsForComponents(
  affectedComponentIds: StatusComponentId[],
  incidentId?: StatusIncidentId
): Promise<ActiveStatusSubscription[]> {
  const [subscriptions, follows] = await Promise.all([
    getActivePageSubscriptions(affectedComponentIds),
    incidentId ? getActiveIncidentFollowers(incidentId) : Promise.resolve([]),
  ])
  return [
    ...subscriptions,
    ...follows.map((principalId) => ({
      principalId,
      scope: 'incident' as const,
      componentIds: [],
    })),
  ]
}

/** The people actively following one incident. Delivery is not cut off when
 *  the incident ends, so its resolved update, and an update after a reopen,
 *  still reach them. */
async function getActiveIncidentFollowers(incidentId: StatusIncidentId): Promise<PrincipalId[]> {
  const rows = await db
    .select({ principalId: statusIncidentSubscriptions.principalId })
    .from(statusIncidentSubscriptions)
    .where(
      and(
        eq(statusIncidentSubscriptions.incidentId, incidentId),
        isNull(statusIncidentSubscriptions.unsubscribedAt)
      )
    )
  return rows.map((r) => r.principalId)
}

async function getActivePageSubscriptions(
  affectedComponentIds: StatusComponentId[]
): Promise<ActiveStatusSubscription[]> {
  return db
    .select({
      principalId: statusSubscriptions.principalId,
      scope: statusSubscriptions.scope,
      componentIds: statusSubscriptions.componentIds,
    })
    .from(statusSubscriptions)
    .where(activePageSubscriptionFor(affectedComponentIds))
}
