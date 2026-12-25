import type { UserId } from '@quackback/ids'
import { eq, principal, type Transaction } from '@/lib/server/db'

/**
 * Invitations, promotions and portal removal lock team roles, then the
 * principal, then the account. Profile saves only need the last two locks.
 * Take the same order for profile updates, even when the account must be
 * checked first (for example, to replace an avatar). The person may not
 * have a principal yet. Let the account update handle a missing user.
 */
export async function lockPrincipalForProfile(tx: Transaction, userId: UserId): Promise<void> {
  await tx
    .select({ id: principal.id })
    .from(principal)
    .where(eq(principal.userId, userId))
    .for('no key update')
}
