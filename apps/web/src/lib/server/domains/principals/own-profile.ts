import type { UserId } from '@quackback/ids'
import { db, eq, user } from '@/lib/server/db'
import { NotFoundError } from '@/lib/shared/errors'
import { reevaluateSegmentsForPerson } from '../segments/segment-person-change'
import { lockPrincipalForProfile } from './profile-write-lock'
import { syncPrincipalProfile } from './principal.service'

export async function changeOwnProfile(
  userId: UserId,
  input: { name?: string; language?: string | null }
) {
  const name = input.name?.trim()
  const updated = await db.transaction(async (tx) => {
    if (name !== undefined) await lockPrincipalForProfile(tx, userId)
    const [row] = await tx
      .update(user)
      .set({
        ...(name !== undefined ? { name } : {}),
        ...(input.language !== undefined ? { preferredLanguage: input.language } : {}),
      })
      .where(eq(user.id, userId))
      .returning({
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
        imageKey: user.imageKey,
      })
    if (!row) throw new NotFoundError('USER_NOT_FOUND', 'User not found')
    if (name !== undefined) await syncPrincipalProfile(userId, { displayName: name }, tx)
    return row
  })
  if (name !== undefined) {
    await reevaluateSegmentsForPerson({ userId }, ['name'], 'profile_name')
  }
  return { ...updated, hasCustomAvatar: !!updated.imageKey }
}
