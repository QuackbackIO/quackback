/**
 * Notification Types
 *
 * Type definitions for in-app notifications
 */

import type { NotificationId, PostId, PostCommentId, PrincipalId } from '@quackback/ids'

/**
 * Notification event types that can trigger in-app notifications
 */
export type NotificationType =
  | 'post_status_changed'
  | 'comment_created'
  | 'post_mentioned'
  | 'post_moderated'
  | 'changelog_published'
  | 'status_incident'
  | 'chat_message'
  | 'chat_mention'
  | 'ticket_status_changed'
  | 'conversation_assigned'
  | 'post_owner_assigned'
  | 'post_subscriber_added'
  | 'ticket_assigned'
  | 'ticket_replied'
  | 'ticket_note_added'
  | 'ticket_external_status_changed'
  | 'ticket_subscriber_added'
  | 'ticket_created'
  | 'ticket_due_soon'
  | 'ticket_overdue'
  | 'sla_warning'
  | 'sla_breach'
  | 'comment_mentioned'
  | 'assistant_handed_off'
  | 'sending_domain_live'
  | 'sending_domain_needs_attention'
  | 'domain_needs_attention'
  | 'status_monitor_alert'

/**
 * Input for creating a single notification
 */
export interface CreateNotificationInput {
  principalId: PrincipalId
  type: NotificationType
  title: string
  body?: string
  postId?: PostId
  commentId?: PostCommentId
  metadata?: Record<string, unknown>
}

/**
 * Notification as stored in the database
 */
export interface Notification {
  id: NotificationId
  principalId: PrincipalId
  type: NotificationType
  title: string
  body: string | null
  postId: PostId | null
  commentId: PostCommentId | null
  metadata: Record<string, unknown> | null
  readAt: Date | null
  archivedAt: Date | null
  createdAt: Date
}

/**
 * Notification with related entities for display
 */
export interface NotificationWithPost extends Notification {
  post?: {
    id: PostId
    title: string
    boardSlug: string
  } | null
}

/**
 * Result from paginated notification queries
 */
export interface NotificationListResult {
  notifications: NotificationWithPost[]
  total: number
  unreadCount: number
  hasMore: boolean
}

/**
 * Options for querying notifications
 */
export interface GetNotificationsOptions {
  limit?: number
  offset?: number
  unreadOnly?: boolean
}
