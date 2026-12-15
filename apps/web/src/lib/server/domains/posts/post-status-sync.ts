import { eq, posts, postStatuses, boards, postActivity, type Transaction } from '@/lib/server/db'
import type { PostId, PostStatusId, PrincipalId } from '@quackback/ids'
import { emit } from '@/lib/server/events/emit'
import { postStatusChanged } from '@/lib/server/events/catalogue/post'
import { inboundStatusRule, type StatusRule } from '@/lib/server/integrations/status-mapping'
import { takeOverHeldStatusNotice } from './post.status-hold'

/** The inbound receipt owns this transaction, including activity and the domain outbox. */
export async function applySyncedPostStatus(
  tx: Transaction,
  postId: PostId,
  rules: StatusRule[],
  principalId: PrincipalId,
  external: Record<string, unknown> & { externalStatus: string },
  fallbackStatus?: string
) {
  const [post] = await tx.select().from(posts).where(eq(posts.id, postId)).for('no key update')
  if (!post || post.deletedAt) throw new Error('Post unavailable')
  await tx
    .insert(postActivity)
    .values({ postId, principalId, type: 'external.status_changed', metadata: external })
  // Match under the post lock. The post can move boards while a receipt is queued.
  const rule = inboundStatusRule(rules, external.externalStatus, post.boardId, fallbackStatus)
  if (!rule || rule.postStatusId === post.statusId) return
  const statusId = rule.postStatusId as PostStatusId
  const [target, previous, board] = await Promise.all([
    tx.query.postStatuses.findFirst({ where: eq(postStatuses.id, statusId) }),
    post.statusId
      ? tx.query.postStatuses.findFirst({ where: eq(postStatuses.id, post.statusId) })
      : null,
    tx.query.boards.findFirst({ where: eq(boards.id, post.boardId) }),
  ])
  if (!target || !board) throw new Error('Status mapping unavailable')
  if (target.deletedAt || board.deletedAt) return
  await tx.update(posts).set({ statusId, updatedAt: new Date() }).where(eq(posts.id, postId))
  // A quiet move must also retire any pending notice for the prior status.
  const tookOver = await takeOverHeldStatusNotice(postId, statusId, rule.notify, tx)
  await tx.insert(postActivity).values({
    postId,
    principalId,
    type: 'status.changed',
    metadata: {
      fromName: previous?.name ?? 'Open',
      fromColor: previous?.color ?? null,
      toName: target.name,
      toSlug: target.slug,
      toColor: target.color,
    },
  })
  await emit(tx, postStatusChanged, {
    entityId: postId,
    actor: { type: 'service', id: principalId },
    payload: {
      post: { id: postId, title: post.title, boardId: board.id, boardSlug: board.slug },
      previousStatus: previous?.name ?? 'Open',
      newStatus: target.name,
      ...(!rule.notify ? { notifySubscribers: false } : {}),
      ...(tookOver ? { followersToldSeparately: true } : {}),
    },
    context: { source: 'integration-sync' },
  })
}
