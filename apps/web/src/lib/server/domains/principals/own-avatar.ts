import type { UserId } from '@quackback/ids'
import { and, db, eq, isNull, user } from '@/lib/server/db'
import { ForbiddenError, ConflictError } from '@/lib/shared/errors'
import { isOwnAvatarKey } from '@/lib/server/storage/avatar-keys'
import { deleteObject } from '@/lib/server/storage/s3'
import { lockPrincipalForProfile } from './profile-write-lock'
import { syncPrincipalProfile } from './principal.service'

/** Only replace the key that was read. Never delete a legacy object or a
 * key outside this uploader's folder, even if an old profile refers to it. */
export async function changeOwnAvatar(userId: UserId, key: string | null) {
  const current = await db.query.user.findFirst({
    where: eq(user.id, userId),
    columns: { imageKey: true },
  })
  const previous = current?.imageKey ?? null
  if (key !== null && key !== previous && !isOwnAvatarKey(key, userId))
    throw new ForbiddenError('AVATAR_NOT_YOURS', 'That image was not uploaded by you')
  const updated = await db.transaction(async (tx) => {
    await lockPrincipalForProfile(tx, userId)
    const [row] = await tx
      .update(user)
      .set({ imageKey: key })
      .where(
        and(
          eq(user.id, userId),
          previous === null ? isNull(user.imageKey) : eq(user.imageKey, previous)
        )
      )
      .returning({
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
        imageKey: user.imageKey,
      })
    if (!row)
      throw new ConflictError('AVATAR_CHANGED', 'The profile changed. Reload it and try again.')
    await syncPrincipalProfile(userId, { avatarKey: key }, tx)
    return row
  })
  if (previous && previous !== key && isOwnAvatarKey(previous, userId)) {
    try {
      await deleteObject(previous)
    } catch {
      /* The old object may already be gone. */
    }
  }
  return { ...updated, hasCustomAvatar: !!updated.imageKey }
}
