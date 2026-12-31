import { notTestPrincipal } from '@/lib/server/test-data'
import {
  and,
  posts,
  postComments,
  postCommentReactions,
  principal,
  postVotes,
  conversationMessages,
  sql,
} from '@/lib/server/db'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

// The people directory is a team view. Directory access on its own grants
// no right to read unpublished feedback or infer an internal discussion.
// Count filters, ordering and previews must use the same visibility rules.
export function directoryActivity(permissions: Iterable<PermissionKey>, aliased = false) {
  const held = new Set(permissions)
  const postState = aliased ? sql`activity_posts.moderation_state` : posts.moderationState
  const postDeleted = aliased ? sql`activity_posts.deleted_at` : posts.deletedAt
  const commentState = aliased
    ? sql`activity_comments.moderation_state`
    : postComments.moderationState
  const privateComment = aliased ? sql`activity_comments.is_private` : postComments.isPrivate
  const commentDeleted = aliased ? sql`activity_comments.deleted_at` : postComments.deletedAt
  return {
    post: and(
      sql`${postDeleted} IS NULL`,
      held.has(PERMISSIONS.POST_VIEW_PRIVATE)
        ? sql`${postState} <> 'deleted'`
        : sql`${postState} = 'published'`
    ),
    comment: and(
      sql`${commentDeleted} IS NULL`,
      held.has(PERMISSIONS.COMMENT_MODERATE)
        ? sql`${commentState} <> 'deleted'`
        : sql`${commentState} = 'published'`,
      held.has(PERMISSIONS.COMMENT_VIEW_PRIVATE) ? undefined : sql`${privateComment} = false`
    ),
  }
}

/**
 * The canonical lead definition. A lead is an ENGAGED anonymous principal:
 * they authored something (message, post, vote, comment, reaction) or
 * volunteered a contact email. A minted-but-idle anonymous session is a
 * visitor, not a lead, and never appears in the directory (the analytics
 * Visitors section covers that tier). Receiving an agent-started conversation
 * does not qualify either: the visitor becomes a lead when they reply. All
 * the EXISTS probes run on indexed principal_id columns.
 */
export function leadEngagementWhere(permissions: Iterable<PermissionKey>) {
  const visibility = directoryActivity(permissions)
  // The principal itself is never a test customer (callers filter it), so its
  // own posts and messages are real; engagement with a test customer's idea
  // is not.
  return sql`(
    ${principal.contactEmail} IS NOT NULL
    OR EXISTS (SELECT 1 FROM ${conversationMessages}
      WHERE ${conversationMessages.principalId} = ${principal.id}
        AND ${conversationMessages.workspaceThreadKey} IS NULL)
    OR EXISTS (SELECT 1 FROM ${posts} WHERE ${posts.principalId} = ${principal.id} AND ${visibility.post})
    OR EXISTS (SELECT 1 FROM ${postVotes}
      INNER JOIN ${posts} ON ${posts.id} = ${postVotes.postId}
      WHERE ${postVotes.principalId} = ${principal.id} AND ${visibility.post}
        AND ${notTestPrincipal(posts.principalId)})
    OR EXISTS (SELECT 1 FROM ${postComments}
      INNER JOIN ${posts} ON ${posts.id} = ${postComments.postId}
      WHERE ${postComments.principalId} = ${principal.id} AND ${visibility.post} AND ${visibility.comment}
        AND ${notTestPrincipal(posts.principalId)})
    OR EXISTS (SELECT 1 FROM ${postCommentReactions}
      INNER JOIN ${postComments} ON ${postComments.id} = ${postCommentReactions.commentId}
      INNER JOIN ${posts} ON ${posts.id} = ${postComments.postId}
      WHERE ${postCommentReactions.principalId} = ${principal.id} AND ${visibility.post} AND ${visibility.comment}
        AND ${notTestPrincipal(posts.principalId)}
        AND ${notTestPrincipal(postComments.principalId)})
  )`
}

/**
 * Build a SQL comparison for activity count filters.
 */
export function buildCountCondition(countExpr: ReturnType<typeof sql>, op: string, value: number) {
  switch (op) {
    case 'gt':
      return sql`${countExpr} > ${value}`
    case 'gte':
      return sql`${countExpr} >= ${value}`
    case 'lt':
      return sql`${countExpr} < ${value}`
    case 'lte':
      return sql`${countExpr} <= ${value}`
    case 'eq':
      return sql`${countExpr} = ${value}`
    default:
      return sql`${countExpr} >= ${value}`
  }
}
