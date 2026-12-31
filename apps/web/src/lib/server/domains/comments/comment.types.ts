/**
 * Input/Output types for CommentService operations
 */

import type { PostId, PostCommentId, BoardId, PrincipalId, PostStatusId } from '@quackback/ids'
import type { CommentStatusChange } from '@/lib/shared'
import type { TiptapContent } from '@/lib/shared/db-types'
import type { ConversationAttachment as StoredAttachment } from '@/lib/server/db'
import type { ConversationAttachment as ClientAttachment } from '@/lib/shared/conversation/types'

/**
 * Input for creating a new comment
 */
export interface CreateCommentInput {
  postId: PostId
  content: string
  /** Pre-computed TipTap doc from the rich editor. Server derives one from
   * `content` when omitted so API clients posting raw markdown still get the
   * fast read path. */
  contentJson?: TiptapContent | null
  parentId?: PostCommentId | null
  /** Optional status change to apply atomically with the comment */
  statusId?: PostStatusId | null
  /** Whether this comment is only visible to team members */
  isPrivate?: boolean
  /** Override creation timestamp (admin-only, for imports) */
  createdAt?: Date
  /**
   * Files the comment carries, by the id their upload returned
   * (`files.attach.ts`). At most 10.
   */
  attachments?: ReadonlyArray<{ fileId: string }>
}

/**
 * Input for updating an existing comment
 */
export interface UpdateCommentInput {
  content?: string
  contentJson?: TiptapContent | null
}

/**
 * Result of creating a comment, including post info for event building
 */
export interface CreateCommentResult {
  comment: {
    id: PostCommentId
    postId: PostId
    content: string
    parentId: PostCommentId | null
    principalId: PrincipalId
    isTeamMember: boolean
    isPrivate: boolean
    createdAt: Date
    statusChangeFromId: PostStatusId | null
    statusChangeToId: PostStatusId | null
    /** As stored: a client gets them through `commentForClient` or the API shape. */
    attachments: StoredAttachment[] | null
  }
  post: {
    id: PostId
    title: string
    boardSlug: string
  }
}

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
 * Comment with nested replies (threaded structure)
 */
export interface CommentThread {
  id: PostCommentId
  postId: PostId
  parentId: PostCommentId | null
  principalId: PrincipalId
  authorName: string | null
  content: string
  contentJson?: TiptapContent | null
  isTeamMember: boolean
  isPrivate: boolean
  createdAt: Date
  avatarUrl?: string | null
  statusChange?: CommentStatusChange | null
  /** The comment's files, each read through its stable link. */
  attachments: ClientAttachment[]
  replies: CommentThread[]
  reactions: CommentReactionCount[]
}

/**
 * Result of a reaction operation
 */
export interface ReactionResult {
  /** Whether the reaction was added (true) or removed (false) */
  added: boolean
  /** Updated reaction counts */
  reactions: CommentReactionCount[]
}

/**
 * Full context of a comment including its post and board
 * Used by public API routes that need to check permissions
 */
export interface CommentContext {
  comment: {
    id: PostCommentId
    postId: PostId
    content: string
    parentId: PostCommentId | null
    principalId: PrincipalId
    createdAt: Date
  }
  post: {
    id: PostId
    boardId: BoardId
    title: string
  }
  board: {
    id: BoardId
    name: string
    slug: string
  }
}

/**
 * Result of checking edit/delete permission
 */
export interface CommentPermissionCheckResult {
  allowed: boolean
  reason?: string
}
