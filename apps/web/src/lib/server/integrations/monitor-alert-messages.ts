/**
 * Finding a channel's Down alert message again, so what follows it lands with
 * it: Slack and Discord edit the alert in place when its incident posts (and
 * post a new message, since an edit notifies nobody), and thread the recovery
 * under it.
 *
 * A delivered Down alert is recorded on the sync ledger like every chat
 * delivery: its source is the downtime, its remote id the message id, and
 * its result names the alert and the channel.
 */
import { and, db, desc, eq, isNotNull, sql } from '@/lib/server/db'
import { integrationSyncOperations as operations } from '@/lib/server/db'

/** What a hook returns for a delivered monitor alert, kept on the ledger. */
export function monitorAlertReceipt(
  messageId: string | undefined,
  kind: string,
  channelId: string
): Record<string, unknown> {
  return { ...(messageId ? { externalId: messageId } : {}), alert: kind, channelId }
}

/** The id of the latest Down alert message posted to this channel for the downtime. */
export async function findDownAlertMessage(args: {
  provider: string
  integrationId: string
  channelId: string
  downtimeId: string
}): Promise<string | null> {
  const [row] = await db
    .select({ remoteId: operations.remoteId })
    .from(operations)
    .where(
      and(
        eq(operations.provider, args.provider),
        eq(operations.integrationId, args.integrationId),
        eq(operations.sourceType, 'status_downtime'),
        eq(operations.sourceId, args.downtimeId),
        eq(operations.state, 'succeeded'),
        isNotNull(operations.remoteId),
        sql`${operations.result}->>'alert' = 'down'`,
        sql`${operations.result}->>'channelId' = ${args.channelId}`
      )
    )
    .orderBy(desc(operations.createdAt))
    .limit(1)
  return row?.remoteId ?? null
}
