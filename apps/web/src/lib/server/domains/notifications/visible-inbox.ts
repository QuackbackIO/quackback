import {
  and,
  db,
  desc,
  eq,
  inArray,
  isNull,
  isNotNull,
  lt,
  or,
  sql,
  boards,
  inAppNotifications as bell,
  posts,
} from '@/lib/server/db'
import type { NotificationId, PrincipalId } from '@quackback/ids'
import type { Actor } from '@/lib/server/policy'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { ValidationError, NotFoundError } from '@/lib/shared/errors'
import {
  openableBell,
  visibleBoardJoin,
  visiblePostJoin,
  type NotificationSources,
} from './notification-audience'

interface Recipient {
  principalId: PrincipalId
  actor: Actor
  sources: NotificationSources
}

function accessible({ principalId, actor, sources }: Recipient) {
  return and(
    eq(bell.principalId, principalId),
    isNull(bell.archivedAt),
    openableBell(actor, sources)
  )
}

export async function listVisible(
  recipient: Recipient,
  options: { limit: number; unreadOnly: boolean; cursor?: NotificationId }
) {
  const { actor, principalId } = recipient
  const { cursor, limit, unreadOnly } = options
  const conditions = [accessible(recipient), unreadOnly ? isNull(bell.readAt) : undefined]
  if (cursor) {
    // A user can mark the last item read or archive it between requests.
    // Resolve the cursor in their own history, independent of current filters.
    const [anchor] = await db
      .select({ at: sql<string>`${bell.createdAt}::text` })
      .from(bell)
      .where(and(eq(bell.principalId, principalId), eq(bell.id, cursor)))
      .limit(1)
    if (!anchor) throw new ValidationError('INVALID_CURSOR', 'Restart the list for this account.')
    const at = sql`${anchor.at}::timestamptz`
    conditions.push(or(lt(bell.createdAt, at), and(eq(bell.createdAt, at), lt(bell.id, cursor))))
  }
  const rows = await db
    .select({
      id: bell.id,
      type: bell.type,
      title: bell.title,
      body: bell.body,
      postId: bell.postId,
      commentId: bell.commentId,
      metadata: bell.metadata,
      readAt: bell.readAt,
      createdAt: bell.createdAt,
    })
    .from(bell)
    .leftJoin(posts, visiblePostJoin(actor))
    .leftJoin(boards, visibleBoardJoin(actor))
    .where(and(...conditions))
    .orderBy(desc(bell.createdAt), desc(bell.id))
    .limit(limit + 1)
  const hasMore = rows.length > limit
  const data = rows.slice(0, limit).map(({ metadata, ...row }) => {
    const link = (field: string) => (typeof metadata?.[field] === 'string' ? metadata[field] : null)
    const ticketId = link('ticketId')
    // Never return raw event metadata. A ticket and a linked conversation
    // may be assigned to different teams.
    return {
      ...row,
      ticketId,
      conversationId: ticketId ? null : link('conversationId'),
      changelogId: link('changelogId'),
      incidentId: link('incidentId'),
    }
  })
  return { data, pagination: { hasMore, cursor: hasMore ? data.at(-1)!.id : null } }
}

export async function changeVisible(
  recipient: Recipient,
  action: 'read' | 'archive',
  id?: NotificationId
) {
  const { actor } = recipient
  const archive = action === 'archive'
  // An archive-all action only applies to read rows. Read-all cannot
  // dismiss another team's notifications by changing scope or assignment.
  const state = id ? undefined : archive ? isNotNull(bell.readAt) : isNull(bell.readAt)
  const targets = db
    .select({ id: bell.id })
    .from(bell)
    .leftJoin(posts, visiblePostJoin(actor))
    .leftJoin(boards, visibleBoardJoin(actor))
    .where(and(accessible(recipient), id ? eq(bell.id, id) : undefined, state))
  const change = db
    .update(bell)
    .set(archive ? { archivedAt: new Date() } : { readAt: sql`coalesce(${bell.readAt},now())` })
    .where(
      and(
        eq(bell.principalId, recipient.principalId),
        isNull(bell.archivedAt),
        state,
        inArray(bell.id, targets)
      )
    )
    .returning({ id: bell.id })
  // Drizzle wraps a statement interpolated as a SQLWrapper in parentheses.
  const result = await db.execute(
    sql`with changed as ${change} select count(*)::int as count from changed`
  )
  const count = getExecuteRows<{ count: number }>(result)[0]?.count ?? 0
  if (id && !count) throw new NotFoundError('NOTIFICATION_NOT_FOUND', 'Notification not found.')
  return { count }
}
