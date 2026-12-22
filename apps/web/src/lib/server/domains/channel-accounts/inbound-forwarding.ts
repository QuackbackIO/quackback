import type { TeamId } from '@quackback/ids'
import {
  and,
  channelAccounts,
  db,
  emailInboundAddresses,
  eq,
  isNull,
  sql,
  type ChannelAccount,
  type ChannelAccountConfig,
} from '@/lib/server/db'
import { invalidatePlanLimits } from '@/lib/server/domains/plan-limits/plan-limits.cache'
import { enforceInboundEmailAddressLimit } from '@/lib/server/domains/settings/tier-enforce'
import { getTierLimits } from '@/lib/server/domains/settings/tier-limits.service'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { forwardingAddresses } from './inbound-addresses'
import { chooseInboxForSupportIfUnset } from './email-senders'

export class ChannelAddressInUseError extends ConflictError {
  constructor(readonly address: string) {
    super('ADDRESS_IN_USE', `${address} is already used by your support inbox.`)
  }
}

/** The existing inbox stays the transport for every product address.
 * The first address continues to use the original forwardingTarget field.
 * The other rows are addressable independently and consume a slot apiece. */
export async function changeForwarding(
  owningTeamId: TeamId,
  previous: string | null | undefined,
  next: string | null,
  provider?: ChannelAccountConfig['provider']
): Promise<ChannelAccount | null> {
  const limit = next ? (await getTierLimits()).maxInboundEmailAddresses : null
  let created = false
  const result = await db.transaction(async (tx) => {
    // Serialize the read/modify/write with slot enforcement and concurrent
    // edits, including promotion of another address after removing the first.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('quackback:inbound_route_slot'))`)
    const read = async () =>
      (
        await tx
          .select()
          .from(channelAccounts)
          .where(
            and(
              eq(channelAccounts.role, 'inbound'),
              eq(channelAccounts.channel, 'email'),
              eq(channelAccounts.owningTeamId, owningTeamId),
              isNull(channelAccounts.deletedAt)
            )
          )
          .for('update')
          .limit(1)
      )[0]
    let account = await read()
    if (!account && !next) return null
    if (!account && next && !previous) {
      await enforceInboundEmailAddressLimit(limit, tx)
      // The first delivery can concurrently provision the platform inbox.
      const [row] = await tx
        .insert(channelAccounts)
        .values({ owningTeamId, role: 'inbound', config: { provider, forwardingTarget: next } })
        .onConflictDoNothing({
          target: channelAccounts.owningTeamId,
          where: sql`role = 'inbound' AND channel = 'email' AND deleted_at IS NULL`,
        })
        .returning()
      if (row) {
        created = true
        return row
      }
      account = await read()
    }
    if (!account) throw new NotFoundError('NOT_FOUND', 'The inbox no longer exists.')
    const addresses = await forwardingAddresses(account, tx)
    // Older clients edit/clear the first address. New clients name the row
    // being edited, so stale forms cannot overwrite a different address.
    const target = previous === undefined ? addresses[0] : previous?.trim().toLowerCase()
    if (target && !addresses.includes(target))
      throw new NotFoundError('NOT_FOUND', 'The address has already changed.')
    if (
      next &&
      next !== target &&
      (addresses.includes(next) || account.address?.toLowerCase() === next)
    )
      throw new ChannelAddressInUseError(next)
    if (next && !target && (addresses.length || account.address || limit === 0))
      await enforceInboundEmailAddressLimit(limit, tx)
    const sameAccount = eq(emailInboundAddresses.channelAccountId, account.id)
    const drop = async (address: string) =>
      tx
        .delete(emailInboundAddresses)
        .where(and(sameAccount, eq(emailInboundAddresses.address, address)))
    const first = account.config.forwardingTarget?.trim().toLowerCase()
    let config = account.config
    if (target ? target === first : !first && !account.address) {
      const replacement = next ?? addresses[1]
      if (!next && replacement) await drop(replacement)
      const { forwardingTarget: _old, ...rest } = config
      config = replacement
        ? { ...rest, forwardingTarget: replacement, provider: rest.provider ?? provider }
        : rest
    } else if (target && next) {
      await tx
        .update(emailInboundAddresses)
        .set({ address: next })
        .where(and(sameAccount, eq(emailInboundAddresses.address, target)))
    } else if (target) await drop(target)
    else if (next)
      await tx.insert(emailInboundAddresses).values({ channelAccountId: account.id, address: next })
    const [updated] = await tx
      .update(channelAccounts)
      .set({ config, updatedAt: new Date() })
      .where(eq(channelAccounts.id, account.id))
      .returning()
    return updated
  })
  if (created) await chooseInboxForSupportIfUnset()
  await invalidatePlanLimits()
  return result
}
