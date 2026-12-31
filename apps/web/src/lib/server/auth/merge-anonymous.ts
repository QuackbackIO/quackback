/**
 * Orchestration for the two anonymous merge paths. The table-by-table work
 * lives in the principal re-point registry (domains/principals/
 * principal-repoint.ts, enforced complete by its schema-walking test) and
 * identity teardown in the principal factory; this module only sequences them
 * inside one transaction.
 *
 * Paths:
 * - mergeAnonymousToIdentified: the anonymous principal's activity moves onto
 *   an existing identified principal, then the anonymous identity is deleted.
 *   Used by portal sign-in to an existing account (onLinkAccount) and the
 *   widget identify previousToken merge.
 * - absorbSignupIntoAnonymous: a brand-new signup is absorbed INTO the
 *   anonymous user, which keeps its sessions/principal/activity and takes on
 *   the real identity. Used by onLinkAccount when the link target is a fresh
 *   account.
 */
import type { PrincipalId, UserId } from '@quackback/ids'
import { db, account, session, user, eq, inArray } from '@/lib/server/db'
import { isTeamMember } from '@/lib/shared/roles'
import { isTestCustomer } from '@/lib/server/test-data'
import {
  lockMergePrincipals,
  repointPrincipalActivity,
} from '@/lib/server/domains/principals/principal-repoint'
import {
  deleteAnonymousIdentity,
  updatePrincipalFields,
} from '@/lib/server/domains/principals/principal.factory'

export interface MergeAnonymousParams {
  /** The anonymous principal being merged FROM */
  anonPrincipalId: PrincipalId
  /** The identified principal being merged INTO */
  targetPrincipalId: PrincipalId
  /** The anonymous user ID (for session/user cleanup) */
  anonUserId: UserId
  /** Display name of the anonymous user (for notification title fixup) */
  anonDisplayName: string
  /** Display name of the target user (for notification title fixup) */
  targetDisplayName: string
}

/** True only if this call transferred the visitor and removed their old account. */
export async function mergeAnonymousToIdentified(params: MergeAnonymousParams): Promise<boolean> {
  const { anonPrincipalId, targetPrincipalId, anonUserId, anonDisplayName, targetDisplayName } =
    params

  // A teammate's test customer is never folded into a real identity: its
  // threads and ideas would become real data.
  if (await isTestCustomer(anonPrincipalId)) return false

  return db.transaction(async (tx) => {
    const rows = await lockMergePrincipals(tx, {
      principalIds: [anonPrincipalId, targetPrincipalId],
    })
    const source = rows.find((row) => row.id === anonPrincipalId)
    const target = rows.find((row) => row.id === targetPrincipalId)
    // A removal or another sign-in may have finished while we waited.
    // Never delete a visitor's account on the strength of a stale link.
    if (!target || source?.type !== 'anonymous' || source.userId !== anonUserId) return false
    await repointPrincipalActivity(tx, anonPrincipalId, targetPrincipalId, {
      displayNames: { from: anonDisplayName || 'Anonymous', to: targetDisplayName },
      skipBlockTransfer: isTeamMember(target.role),
    })
    await deleteAnonymousIdentity({ principalId: anonPrincipalId, userId: anonUserId }, tx)
    return true
  })
}

export interface AbsorbSignupParams {
  /** The anonymous user being kept (its sessions, principal, and activity survive). */
  anonUserId: UserId
  anonPrincipalId: PrincipalId | null
  /** The freshly created signup user being absorbed and deleted. */
  newUserId: UserId
  newUserPrincipalId: PrincipalId | null
  /** Real identity stamped onto the surviving (previously anonymous) user. */
  name: string
  email: string
  image: string | null
  /** Display name for the upgraded principal. */
  displayName: string
}

/**
 * SIGN-UP absorb: keep the anonymous user, absorb the new user into it. This
 * preserves sessions, principal, votes, comments on the same userId. Returns
 * the principal-cache keys for the caller to bust after commit (the
 * principal's type flips from 'anonymous' to 'user').
 */
export async function absorbSignupIntoAnonymous(
  params: AbsorbSignupParams
): Promise<{ cacheKeysToBust: readonly string[] }> {
  const { anonUserId, anonPrincipalId, newUserId, newUserPrincipalId } = params

  // A test customer never becomes a real account; the signup keeps its own.
  if (await isTestCustomer(anonPrincipalId)) return { cacheKeysToBust: [] }

  let cacheKeysToBust: readonly string[] = []
  await db.transaction(async (tx) => {
    // Verification locks a user before clearing sign-ins. Moving a session
    // also locks the surviving user through its foreign key. Lock both people
    // before either user, in a stable order, before touching any sign-ins.
    const userIds = [anonUserId, newUserId]
    await lockMergePrincipals(tx, { userIds })
    await tx
      .select({ id: user.id })
      .from(user)
      .where(inArray(user.id, userIds))
      .orderBy(user.id)
      .for('update')

    // Move account+session refs to the anon user (before deleting the new user)
    await Promise.all([
      tx.update(account).set({ userId: anonUserId }).where(eq(account.userId, newUserId)),
      tx.update(session).set({ userId: anonUserId }).where(eq(session.userId, newUserId)),
    ])

    // The signup principal normally has no activity, but anything it did
    // acquire follows the surviving principal via the same registry as the
    // sign-in merge.
    if (newUserPrincipalId && anonPrincipalId) {
      await repointPrincipalActivity(tx, newUserPrincipalId, anonPrincipalId)
    }

    // Delete the new identity (frees the email for the anon user update)
    await deleteAnonymousIdentity({ principalId: newUserPrincipalId, userId: newUserId }, tx)

    // As in a signed-in profile edit, write the principal before the account.
    const fieldResult = await updatePrincipalFields(
      { userId: anonUserId },
      { type: 'user', displayName: params.displayName, avatarUrl: params.image },
      { executor: tx }
    )
    await tx
      .update(user)
      .set({
        name: params.name,
        email: params.email,
        emailVerified: true,
        isAnonymous: false,
        image: params.image,
      })
      .where(eq(user.id, anonUserId))
    cacheKeysToBust = fieldResult.cacheKeysToBust
  })

  // The visitor is now an identified person, new to every segment's audience.
  if (anonPrincipalId) {
    const { reevaluateSegmentsForNewcomer } =
      await import('@/lib/server/domains/segments/segment-person-change')
    await reevaluateSegmentsForNewcomer({ principalId: anonPrincipalId }, 'anonymous_signup')
  }

  return { cacheKeysToBust }
}
