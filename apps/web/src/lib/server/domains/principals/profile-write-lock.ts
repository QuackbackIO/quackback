import type { UserId } from '@quackback/ids'
import { eq, principal, user, type Transaction } from '@/lib/server/db'
import { accountDisplayName } from '@/lib/shared/greeting-name'
import { syncPrincipalProfile } from './principal.factory'

/**
 * Invitations, promotions and portal removal lock team roles, then the
 * principal, then the account. Profile saves only need the last two locks.
 * Take the same order for profile updates, even when the account must be
 * checked first (for example, to replace an avatar). The person may not
 * have a principal yet. Let the account update handle a missing user.
 */
export async function lockPrincipalForProfile(tx: Transaction, userId: UserId) {
  const [person] = await tx
    .select({ id: principal.id, role: principal.role, type: principal.type })
    .from(principal)
    .where(eq(principal.userId, userId))
    .for('no key update')
  return person
}

/**
 * Mirror only the supplied fields. Read after locking the principal so a
 * delayed identify or auth hook cannot restore an older profile.
 */
export async function syncPrincipalFromAccount(
  tx: Transaction,
  userId: UserId,
  fields: { name?: unknown; image?: unknown } | 'all'
): Promise<void> {
  const account = await tx.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { name: true, email: true, image: true, imageKey: true },
  })
  if (!account) return
  const displayName =
    fields === 'all' || fields.name !== undefined
      ? accountDisplayName(account.name, account.email)
      : null
  const syncImage = fields === 'all' || fields.image !== undefined
  if (!displayName && !syncImage) return
  await syncPrincipalProfile(
    userId,
    {
      ...(displayName ? { displayName } : {}),
      ...(syncImage ? { avatarUrl: account.image } : {}),
      ...(fields === 'all' ? { avatarKey: account.imageKey } : {}),
    },
    tx
  )
}
