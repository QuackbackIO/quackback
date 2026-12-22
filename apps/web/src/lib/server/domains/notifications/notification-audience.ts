import {
  and,
  eq,
  isNotNull,
  isNull,
  or,
  sql,
  inAppNotifications as bell,
  postComments,
  posts,
  boards,
  tickets,
  conversations,
  conversationParticipants,
  ticketConversations,
  changelogEntries,
} from '@/lib/server/db'
import {
  boardViewFilter,
  postTestViewFilter,
  postViewFilter,
  type Actor,
} from '@/lib/server/policy'
import { can } from '@/lib/server/policy/authorize'
import { conversationFilter } from '@/lib/server/policy/conversations'
import { ticketFilter } from '@/lib/server/policy/tickets'
import { segmentGateFilter } from '@/lib/server/policy/segment-gate'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { categoryGateCondition } from '../changelog/changelog-category.service'

/** A personal account grant identifies the recipient. Each kind of workspace
 * content has its own grant as well. Session clients have no API scope cap. */
export interface NotificationSources {
  feedback: boolean
  chat: boolean
  settings: boolean
}
const sessionSources: NotificationSources = { feedback: true, chat: true, settings: true }

export function visiblePostJoin(actor: Actor) {
  return and(eq(bell.postId, posts.id), isNull(posts.deletedAt), postTestViewFilter(actor))
}
export function visibleBoardJoin(actor: Actor) {
  return and(eq(posts.boardId, boards.id), isNull(boards.deletedAt), boardViewFilter(actor))
}

function visibleComment(actor: Actor) {
  const privateAllowed = can(actor, PERMISSIONS.COMMENT_VIEW_PRIVATE)
  const moderate = can(actor, PERMISSIONS.COMMENT_MODERATE)
  return sql`EXISTS(
   SELECT 1 FROM ${postComments}
   WHERE ${postComments.id}=${bell.commentId}
     AND ${postComments.postId}=${posts.id}
     AND ${postComments.deletedAt} IS NULL
     AND ${postComments.moderationState}<>'deleted'
     AND (${moderate} OR ${postComments.moderationState}='published' OR
       (${postComments.moderationState}='pending' AND ${postComments.principalId}=${bell.principalId}))
     AND (${privateAllowed} OR (NOT ${postComments.isPrivate} AND NOT EXISTS (
       SELECT 1 FROM ${postComments} AS parent
       WHERE parent.id=${postComments.parentId} AND parent.is_private
     )))
 )`
}

// A ticket bell can include both IDs. Authorize its ticket, even if the
// conversation happened to move to a different queue. Internal notes can
// never use the customer branch, including on a teammate's own ticket. A
// customer the ticket is shared with reads the same bells as its requester,
// for as long as they have the thread (participantThreadAccessSql's rule).
function visibleTicket(actor: Actor) {
  return sql`EXISTS(
   SELECT 1 FROM ${tickets}
   WHERE ${tickets.id}=qb_notification_target_id(${bell.metadata}->>'ticketId','ticket')
   AND ${tickets.deletedAt} IS NULL
   AND (${ticketFilter(actor)} OR (
     ${bell.type} IN ('ticket_status_changed','ticket_replied','ticket_created')
     AND coalesce(${bell.metadata}->>'audience','portal')='portal'
     AND (${tickets.requesterPrincipalId}=${bell.principalId} OR EXISTS(
       SELECT 1 FROM ${ticketConversations}
       INNER JOIN ${conversationParticipants}
         ON ${conversationParticipants.conversationId}=${ticketConversations.conversationId}
       WHERE ${ticketConversations.ticketId}=${tickets.id}
         AND ${ticketConversations.ticketType}='customer'
         AND ${conversationParticipants.principalId}=${bell.principalId}
         AND ${conversationParticipants.threadAccess}
     ))
   ))
 )`
}

function visibleConversation(actor: Actor) {
  return sql`EXISTS(
   SELECT 1 FROM ${conversations}
   WHERE ${conversations.id}=qb_notification_target_id(${bell.metadata}->>'conversationId','conversation')
   AND (${conversationFilter(actor)} OR (
     ${bell.type}='chat_message' AND ${conversations.visitorPrincipalId}=${bell.principalId}
   ))
 )`
}

function visibleRelease(actor: Actor) {
  return sql`EXISTS(
   SELECT 1 FROM ${changelogEntries}
   WHERE ${changelogEntries.id}=qb_notification_target_id(${bell.metadata}->>'changelogId','changelog')
     AND ${changelogEntries.deletedAt} IS NULL AND ${changelogEntries.publishedAt}<=now()
     AND ${segmentGateFilter(actor, changelogEntries.segmentIds)}
     AND ${categoryGateCondition(actor, changelogEntries.id)}
 )`
}

/** Used both when projecting stored previews and when counting unread
 * rows. Do not use the permissions originally held by the recipient. */
export function openableBell(actor: Actor, sources: NotificationSources = sessionSources) {
  const settings = sources.settings && can(actor, PERMISSIONS.SETTINGS_MANAGE)
  const domain = sources.settings && (settings || can(actor, PERMISSIONS.SETTINGS_CUSTOM_DOMAIN))
  const status = sources.feedback && can(actor, PERMISSIONS.STATUS_VIEW)
  return and(
    or(isNull(bell.postId), and(isNotNull(posts.id), isNotNull(boards.id), postViewFilter(actor))),
    or(isNull(bell.commentId), visibleComment(actor)),
    sql`CASE
     WHEN ${bell.type} IN ('ticket_status_changed','ticket_assigned','ticket_replied','ticket_note_added','ticket_external_status_changed','ticket_created','ticket_due_soon','ticket_overdue','ticket_subscriber_added')
       OR (${bell.type} IN ('chat_mention','sla_warning','sla_breach') AND ${bell.metadata}->>'ticketId' IS NOT NULL)
       THEN ${sources.chat} AND ${visibleTicket(actor)}
     WHEN ${bell.type} IN ('chat_message','conversation_assigned','chat_mention','assistant_handed_off','sla_warning','sla_breach')
       THEN ${sources.chat} AND ${visibleConversation(actor)}
     WHEN ${bell.type}='changelog_published'
       THEN ${sources.feedback} AND (${bell.metadata}->>'changelogId' IS NULL OR ${visibleRelease(actor)})
     WHEN ${bell.type} IN ('sending_domain_live','sending_domain_needs_attention') THEN ${settings}
     WHEN ${bell.type}='domain_needs_attention' THEN ${domain}
     WHEN ${bell.type}='status_monitor_alert' THEN ${status}
     WHEN ${bell.type} IN ('status_incident','post_status_changed','comment_created','post_mentioned','comment_mentioned','post_moderated','post_owner_assigned','post_subscriber_added')
       THEN ${sources.feedback}
     ELSE false END`
  )!
}
