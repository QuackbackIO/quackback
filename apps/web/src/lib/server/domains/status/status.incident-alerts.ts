/**
 * The alerts sent about monitor incidents, for their Activity on the admin
 * incident page and report: read from the bell rows the alerts rang and the
 * chat deliveries recorded on the sync ledger.
 */
import {
  and,
  db,
  eq,
  inAppNotifications,
  inArray,
  integrationSyncOperations,
  isNotNull,
  sql,
} from '@/lib/server/db'
import { toIsoString } from '@/lib/shared/utils'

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
