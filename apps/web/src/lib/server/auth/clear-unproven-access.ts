/**
 * Remove what an account gathered before control of its address was proven.
 *
 * An account whose email is not verified carries no proof that its password,
 * its provider links or its sessions belong to the person who holds the
 * mailbox. At the moment the address is proven (a completed password reset, or
 * an API caller vouching for it), those are removed so the proven owner
 * inherits none of them. The emailed sign-in link and code do the same through
 * the auth library's own clean-up.
 *
 * Runs on the caller's transaction, together with the write that marks the
 * address verified, so the two land or fail as one.
 */
import { account, and, eq, ne, session, type Transaction } from '@/lib/server/db'
import type { UserId } from '@quackback/ids'

export async function clearUnprovenAccess(
  tx: Transaction,
  userId: UserId,
  opts: {
    /**
     * Keep the password. True only when the proof itself set it: a password
     * reset writes the new password before this runs.
     */
    keepCredential: boolean
  }
): Promise<void> {
  await tx
    .delete(account)
    .where(
      opts.keepCredential
        ? and(eq(account.userId, userId), ne(account.providerId, 'credential'))
        : eq(account.userId, userId)
    )
  await tx.delete(session).where(eq(session.userId, userId))
}
