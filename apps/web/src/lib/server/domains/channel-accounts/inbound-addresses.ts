import {
  and,
  asc,
  channelAccounts,
  db,
  emailInboundAddresses,
  eq,
  isNull,
  sql,
  type ChannelAccount,
  type Database,
} from '@/lib/server/db'

/** Count the original slot, including a workspace that only has a platform
 * inbox, plus every additional address. A removed account releases all of
 * its slots. Keep billing and the transaction-time cap on the same query. */
export async function countInboundAddressSlots(
  exec: Pick<Database, 'select'> = db
): Promise<number> {
  const [row] = await exec
    .select({
      count: sql<number>`(count(distinct ${channelAccounts.id}) + count(${emailInboundAddresses.address}))::int`,
    })
    .from(channelAccounts)
    .leftJoin(emailInboundAddresses, eq(emailInboundAddresses.channelAccountId, channelAccounts.id))
    .where(
      and(
        eq(channelAccounts.role, 'inbound'),
        eq(channelAccounts.channel, 'email'),
        isNull(channelAccounts.deletedAt)
      )
    )
  return row?.count ?? 0
}

export async function forwardingAddresses(
  account: ChannelAccount | null,
  exec: Pick<Database, 'select'> = db
): Promise<string[]> {
  if (!account || account.role !== 'inbound' || account.channel !== 'email' || account.deletedAt)
    return []
  const rows = await exec
    .select({ address: emailInboundAddresses.address })
    .from(emailInboundAddresses)
    .where(eq(emailInboundAddresses.channelAccountId, account.id))
    .orderBy(asc(emailInboundAddresses.createdAt), asc(emailInboundAddresses.address))
  const result = rows.map((r) => r.address)
  if (account.config.forwardingTarget)
    result.unshift(account.config.forwardingTarget.trim().toLowerCase())
  return result
}

export async function configuredRecipients(account: ChannelAccount | null): Promise<string[]> {
  const addresses = await forwardingAddresses(account)
  if (
    account?.role === 'inbound' &&
    account.channel === 'email' &&
    !account.deletedAt &&
    account.address
  )
    addresses.unshift(account.address.trim().toLowerCase())
  return [...new Set(addresses)]
}
