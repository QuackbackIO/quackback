import { db, eq, posts } from '@/lib/server/db'
import type { PostId, PrincipalId } from '@quackback/ids'
import { NotFoundError } from '@/lib/shared/errors'
import { createActivity } from '@/lib/server/domains/activity/activity.service'

export async function setCommentsLocked(id: PostId, locked: boolean, principalId: PrincipalId) {
  const [post] = await db
    .update(posts)
    .set({ isCommentsLocked: locked })
    .where(eq(posts.id, id))
    .returning({ id: posts.id, isCommentsLocked: posts.isCommentsLocked })
  if (!post) throw new NotFoundError('POST_NOT_FOUND', 'Post not found')
  createActivity({
    postId: id,
    principalId,
    type: locked ? 'comments.locked' : 'comments.unlocked',
  })
  return post
}
