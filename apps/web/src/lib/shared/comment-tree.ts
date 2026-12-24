/**
 * Comment tree building utilities
 *
 * Pure functions for transforming flat comment data into nested tree structures.
 * Used by both PostService and CommentService.
 */

import type { TiptapContent } from '@/lib/shared/db-types'
import type { ConversationAttachment } from '@/lib/shared/conversation/types'

/**
 * Reaction count with user status
 */
export interface CommentReactionCount {
  emoji: string
  count: number
  hasReacted: boolean
  /** Display names of who reacted (capped), for the hover tooltip. May be empty
   *  on optimistic updates until the server reconciles. */
  reactors?: string[]
}

/**
 * Status change recorded with a comment
 */
export interface CommentStatusChange {
  fromName: string
  fromColor: string
  toName: string
  toColor: string
}

/**
 * Build a CommentStatusChange from optional from/to status relations.
 * Returns null if either relation is missing.
 */
export function toStatusChange(
  from: { name: string; color: string } | null | undefined,
  to: { name: string; color: string } | null | undefined
): CommentStatusChange | null {
  if (!from || !to) return null
  return {
    fromName: from.name,
    fromColor: from.color,
    toName: to.name,
    toColor: to.color,
  }
}

/**
 * Raw comment data with reactions from database query
 */
export interface CommentWithReactions {
  id: string
  postId: string
  parentId: string | null
  principalId: string
  authorName: string | null
  content: string
  contentJson?: TiptapContent | null
  isTeamMember: boolean
  isPrivate: boolean
  createdAt: Date
  updatedAt?: Date | null
  deletedAt?: Date | null
  deletedByPrincipalId?: string | null
  avatarUrl?: string | null
  statusChange?: CommentStatusChange | null
  moderationState?: 'published' | 'pending' | string | null
  /**
   * The comment's files as a client may hold them (`ownerAttachmentsForClient`),
   * never the stored list: that names stored objects.
   */
  attachments: ConversationAttachment[]
  reactions: Array<{
    emoji: string
    principalId: string
  }>
}

/**
 * Comment node with nested replies and aggregated reactions
 */
export interface CommentTreeNode {
  id: string
  postId: string
  parentId: string | null
  principalId: string
  authorName: string | null
  content: string
  contentJson?: TiptapContent | null
  isTeamMember: boolean
  isPrivate: boolean
  createdAt: Date
  updatedAt: Date | null
  deletedAt: Date | null
  deletedByPrincipalId: string | null
  avatarUrl?: string | null
  statusChange?: CommentStatusChange | null
  moderationState?: 'published' | 'pending' | string | null
  /** The comment's files, each read through its stable link. Empty when it has none. */
  attachments: ConversationAttachment[]
  replies: CommentTreeNode[]
  reactions: CommentReactionCount[]
}

/**
 * Aggregate reactions by emoji, tracking whether the current user has reacted.
 *
 * @param reactions - Array of reaction records
 * @param principalId - Optional principal ID to check for current user's reactions
 * @returns Array of aggregated reaction counts
 */
/** Cap on how many reactor names we carry per emoji (the tooltip elides the
 *  rest as "and N others"). */
const MAX_REACTORS = 20

export function aggregateReactions(
  reactions: Array<{ emoji: string; principalId: string; displayName?: string | null }>,
  principalId?: string
): CommentReactionCount[] {
  const reactionCounts = new Map<
    string,
    { count: number; hasReacted: boolean; reactors: string[] }
  >()

  for (const reaction of reactions) {
    const existing = reactionCounts.get(reaction.emoji) || {
      count: 0,
      hasReacted: false,
      reactors: [],
    }
    existing.count++
    if (principalId && reaction.principalId === principalId) {
      existing.hasReacted = true
    }
    if (existing.reactors.length < MAX_REACTORS) {
      existing.reactors.push(reaction.displayName?.trim() || 'Anonymous')
    }
    reactionCounts.set(reaction.emoji, existing)
  }

  return Array.from(reactionCounts.entries()).map(([emoji, data]) => ({
    emoji,
    count: data.count,
    hasReacted: data.hasReacted,
    reactors: data.reactors,
  }))
}

/**
 * Recursively prune deleted leaf comments and fully-deleted subtrees.
 * A deleted comment is kept only if it has at least one live descendant
 * (preserving the thread structure for context).
 */
function pruneDeletedSubtrees(nodes: CommentTreeNode[]): CommentTreeNode[] {
  return nodes
    .map((node) => ({ ...node, replies: pruneDeletedSubtrees(node.replies) }))
    .filter((node) => !node.deletedAt || node.replies.length > 0)
}

/**
 * Build a nested comment tree from a flat list of comments.
 * Uses two-pass algorithm for O(n) complexity.
 *
 * @param comments - Flat array of comments with reactions
 * @param principalId - Optional principal ID for reaction status
 * @param options - Options: pruneDeleted removes deleted leaves/subtrees (for portal view)
 * @returns Array of root comments with nested replies
 */
export function buildCommentTree<T extends CommentWithReactions>(
  comments: T[],
  principalId?: string,
  options?: { pruneDeleted?: boolean }
): CommentTreeNode[] {
  const commentMap = new Map<string, CommentTreeNode>()
  const rootComments: CommentTreeNode[] = []

  // First pass: create all nodes with aggregated reactions
  for (const comment of comments) {
    const node: CommentTreeNode = {
      id: comment.id,
      postId: comment.postId,
      parentId: comment.parentId,
      principalId: comment.principalId,
      authorName: comment.authorName,
      content: comment.content,
      contentJson: comment.contentJson ?? null,
      isTeamMember: comment.isTeamMember,
      isPrivate: comment.isPrivate,
      createdAt: comment.createdAt,
      updatedAt: comment.updatedAt ?? null,
      deletedAt: comment.deletedAt ?? null,
      deletedByPrincipalId: comment.deletedByPrincipalId ?? null,
      avatarUrl: comment.avatarUrl,
      statusChange: comment.statusChange,
      moderationState: comment.moderationState ?? 'published',
      attachments: comment.attachments,
      replies: [],
      reactions: aggregateReactions(comment.reactions, principalId),
    }
    commentMap.set(comment.id, node)
  }

  // Second pass: build tree structure
  for (const comment of comments) {
    const node = commentMap.get(comment.id)!
    if (comment.parentId) {
      const parent = commentMap.get(comment.parentId)
      if (parent) {
        parent.replies.push(node)
      }
    } else {
      rootComments.push(node)
    }
  }

  if (options?.pruneDeleted) {
    return pruneDeletedSubtrees(rootComments)
  }
  return rootComments
}
