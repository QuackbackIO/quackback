/**
 * What each webhook event means, in the teammate's language, keyed by event
 * id (see `webhook-event-words.ts`).
 */
import { defineMessages, type IntlShape } from 'react-intl'

const DESCRIPTIONS = defineMessages({
  'post.created': {
    id: 'admin.settings.developers.webhookEvents.postCreated.description',
    defaultMessage: 'When a user submits feedback',
  },
  'post.status_changed': {
    id: 'admin.settings.developers.webhookEvents.postStatusChanged.description',
    defaultMessage: 'When a post status is updated',
  },
  'post.updated': {
    id: 'admin.settings.developers.webhookEvents.postUpdated.description',
    defaultMessage: 'When a post title, content, tags, or owner is changed',
  },
  'post.deleted': {
    id: 'admin.settings.developers.webhookEvents.postDeleted.description',
    defaultMessage: 'When a post is soft-deleted',
  },
  'post.restored': {
    id: 'admin.settings.developers.webhookEvents.postRestored.description',
    defaultMessage: 'When a deleted post is restored',
  },
  'post.merged': {
    id: 'admin.settings.developers.webhookEvents.postMerged.description',
    defaultMessage: 'When a duplicate post is merged into a canonical post',
  },
  'post.unmerged': {
    id: 'admin.settings.developers.webhookEvents.postUnmerged.description',
    defaultMessage: 'When a merged post is separated back out',
  },
  'post.voted': {
    id: 'admin.settings.developers.webhookEvents.postVoted.description',
    defaultMessage: 'When a user votes on a post',
  },
  'post.mentioned': {
    id: 'admin.settings.developers.webhookEvents.postMentioned.description',
    defaultMessage: 'When a post @-mentions a teammate or user',
  },
  'post.owner_assigned': {
    id: 'admin.settings.developers.webhookEvents.postOwnerAssigned.description',
    defaultMessage: 'When a post is assigned to a new owner',
  },
  'comment.created': {
    id: 'admin.settings.developers.webhookEvents.commentCreated.description',
    defaultMessage: 'When a comment is posted',
  },
  'comment.updated': {
    id: 'admin.settings.developers.webhookEvents.commentUpdated.description',
    defaultMessage: 'When a comment is edited',
  },
  'comment.deleted': {
    id: 'admin.settings.developers.webhookEvents.commentDeleted.description',
    defaultMessage: 'When a comment is deleted',
  },
  'changelog.published': {
    id: 'admin.settings.developers.webhookEvents.changelogPublished.description',
    defaultMessage: 'When a changelog entry is published',
  },
  'status.incident_created': {
    id: 'admin.settings.developers.webhookEvents.statusIncidentCreated.description',
    defaultMessage: 'When an incident is published on the status page',
  },
  'status.incident_updated': {
    id: 'admin.settings.developers.webhookEvents.statusIncidentUpdated.description',
    defaultMessage: 'When an update is posted to a status page incident',
  },
  'status.maintenance_scheduled': {
    id: 'admin.settings.developers.webhookEvents.statusMaintenanceScheduled.description',
    defaultMessage: 'When a maintenance window is scheduled on the status page',
  },
  'status.maintenance_started': {
    id: 'admin.settings.developers.webhookEvents.statusMaintenanceStarted.description',
    defaultMessage: 'When a scheduled maintenance window begins',
  },
  'status.maintenance_completed': {
    id: 'admin.settings.developers.webhookEvents.statusMaintenanceCompleted.description',
    defaultMessage: 'When a maintenance window ends',
  },
  'status.component_changed': {
    id: 'admin.settings.developers.webhookEvents.statusComponentChanged.description',
    defaultMessage: 'When a status page component changes status',
  },
  'status.monitor_down': {
    id: 'admin.settings.developers.webhookEvents.statusMonitorDown.description',
    defaultMessage:
      'When a monitor is confirmed down, before or without its incident being posted. Includes hidden monitors',
  },
  'status.monitor_up': {
    id: 'admin.settings.developers.webhookEvents.statusMonitorUp.description',
    defaultMessage: 'When a monitor comes back up, or is up for the first time',
  },
  'status.monitor_cert_expiring': {
    id: 'admin.settings.developers.webhookEvents.statusMonitorCertExpiring.description',
    defaultMessage: "When a monitor's certificate crosses one of its expiry warnings",
  },
  'conversation.created': {
    id: 'admin.settings.developers.webhookEvents.conversationCreated.description',
    defaultMessage: 'When a visitor starts a new conversation',
  },
  'conversation.status_changed': {
    id: 'admin.settings.developers.webhookEvents.conversationStatusChanged.description',
    defaultMessage: 'When a conversation moves between open, snoozed, and closed',
  },
  'conversation.assigned': {
    id: 'admin.settings.developers.webhookEvents.conversationAssigned.description',
    defaultMessage: 'When a conversation is assigned to (or unassigned from) an agent',
  },
  'conversation.priority_changed': {
    id: 'admin.settings.developers.webhookEvents.conversationPriorityChanged.description',
    defaultMessage: 'When a conversation priority is changed',
  },
  'conversation.attribute_changed': {
    id: 'admin.settings.developers.webhookEvents.conversationAttributeChanged.description',
    defaultMessage:
      'When a conversation attribute is set or cleared by AI, a teammate, or a customer',
  },
  'conversation.csat_submitted': {
    id: 'admin.settings.developers.webhookEvents.conversationCsatSubmitted.description',
    defaultMessage: 'When a visitor submits a satisfaction rating',
  },
  'conversation.csat_changed': {
    id: 'admin.settings.developers.webhookEvents.conversationCsatChanged.description',
    defaultMessage: 'When a visitor changes a satisfaction rating they already gave',
  },
  'conversation.csat_comment_added': {
    id: 'admin.settings.developers.webhookEvents.conversationCsatCommentAdded.description',
    defaultMessage: 'When a visitor adds the optional comment to a satisfaction rating',
  },
  'assistant.handed_off': {
    id: 'admin.settings.developers.webhookEvents.assistantHandedOff.description',
    defaultMessage: 'When the AI assistant hands a conversation to the team',
  },
  'assistant.resolved': {
    id: 'admin.settings.developers.webhookEvents.assistantResolved.description',
    defaultMessage: 'When the AI assistant settles a conversation without handing off',
  },
  'article.translation_published': {
    id: 'admin.settings.developers.webhookEvents.articleTranslationPublished.description',
    defaultMessage: 'When a help center article is published in one of its other languages',
  },
  'article.translation_updated': {
    id: 'admin.settings.developers.webhookEvents.articleTranslationUpdated.description',
    defaultMessage: 'When the text of one language of a help center article is saved or replaced',
  },
  'article.translation_needs_update': {
    id: 'admin.settings.developers.webhookEvents.articleTranslationNeedsUpdate.description',
    defaultMessage: 'When a help center article changes after one of its translations was made',
  },
  'article.translation_update_ready': {
    id: 'admin.settings.developers.webhookEvents.articleTranslationUpdateReady.description',
    defaultMessage: 'When an AI update of one language of an article is waiting for review',
  },
  'conversation.note_mentioned': {
    id: 'admin.settings.developers.webhookEvents.conversationNoteMentioned.description',
    defaultMessage: 'When an internal note @-mentions a teammate (private content, opt-in)',
  },
  'conversation.customer_unresponsive': {
    id: 'admin.settings.developers.webhookEvents.conversationCustomerUnresponsive.description',
    defaultMessage:
      'When the customer has been silent for a workflow-configured time after the last teammate or AI reply',
  },
  'conversation.teammate_unresponsive': {
    id: 'admin.settings.developers.webhookEvents.conversationTeammateUnresponsive.description',
    defaultMessage:
      "When no teammate has replied for a workflow-configured time after the customer's last message",
  },
  'sla.approaching_breach': {
    id: 'admin.settings.developers.webhookEvents.slaApproachingBreach.description',
    defaultMessage: 'When an applied SLA clock enters its lead-time warning window',
  },
  'sla.breached': {
    id: 'admin.settings.developers.webhookEvents.slaBreached.description',
    defaultMessage: 'When an applied SLA clock passes its due date unsettled',
  },
  'message.created': {
    id: 'admin.settings.developers.webhookEvents.messageCreated.description',
    defaultMessage: 'When a visitor or agent sends a public message',
  },
  'message.note_created': {
    id: 'admin.settings.developers.webhookEvents.messageNoteCreated.description',
    defaultMessage: 'When an agent adds an internal note (private content, opt-in)',
  },
  'message.deleted': {
    id: 'admin.settings.developers.webhookEvents.messageDeleted.description',
    defaultMessage: 'When a public message is deleted',
  },
  'message.updated': {
    id: 'admin.settings.developers.webhookEvents.messageUpdated.description',
    defaultMessage: 'When the author edits a public message',
  },
  'ticket.created': {
    id: 'admin.settings.developers.webhookEvents.ticketCreated.description',
    defaultMessage: 'When a ticket is opened',
  },
  'ticket.status_changed': {
    id: 'admin.settings.developers.webhookEvents.ticketStatusChanged.description',
    defaultMessage: 'When a ticket moves between open, pending, and closed',
  },
  'ticket.assigned': {
    id: 'admin.settings.developers.webhookEvents.ticketAssigned.description',
    defaultMessage: 'When a ticket is assigned to (or unassigned from) an agent or team',
  },
  'ticket.replied': {
    id: 'admin.settings.developers.webhookEvents.ticketReplied.description',
    defaultMessage: 'When an agent or the requester replies on a ticket thread',
  },
  'ticket.note_added': {
    id: 'admin.settings.developers.webhookEvents.ticketNoteAdded.description',
    defaultMessage: 'When an agent adds an internal note to a ticket (private content, opt-in)',
  },
  'ticket.external_status_changed': {
    id: 'admin.settings.developers.webhookEvents.ticketExternalStatusChanged.description',
    defaultMessage:
      'When a tracker issue linked to a ticket changes status on the external platform',
  },
  'ticket.due_changed': {
    id: 'admin.settings.developers.webhookEvents.ticketDueChanged.description',
    defaultMessage: 'When a ticket due date is set, moved, or cleared',
  },
  'ticket.due_soon': {
    id: 'admin.settings.developers.webhookEvents.ticketDueSoon.description',
    defaultMessage: 'When an open ticket is due within the next 24 hours',
  },
  'ticket.overdue': {
    id: 'admin.settings.developers.webhookEvents.ticketOverdue.description',
    defaultMessage: 'When an open ticket passes its due date',
  },
  'ticket.subscriber_added': {
    id: 'admin.settings.developers.webhookEvents.ticketSubscriberAdded.description',
    defaultMessage: 'When someone starts watching a ticket, or a teammate adds them as a watcher',
  },
  'ticket.subscriber_removed': {
    id: 'admin.settings.developers.webhookEvents.ticketSubscriberRemoved.description',
    defaultMessage: 'When someone stops watching a ticket, or a teammate removes them as a watcher',
  },
  'post.subscriber_added': {
    id: 'admin.settings.developers.webhookEvents.postSubscriberAdded.description',
    defaultMessage: 'When someone follows a post, or a teammate subscribes them to it',
  },
  'post.subscriber_removed': {
    id: 'admin.settings.developers.webhookEvents.postSubscriberRemoved.description',
    defaultMessage: 'When someone unfollows a post, or a teammate unsubscribes them from it',
  },
  'ticket.updated': {
    id: 'admin.settings.developers.webhookEvents.ticketUpdated.description',
    defaultMessage: 'When a ticket is renamed',
  },
  'ticket.priority_changed': {
    id: 'admin.settings.developers.webhookEvents.ticketPriorityChanged.description',
    defaultMessage: "When a ticket's priority changes",
  },
  'ticket.reply_updated': {
    id: 'admin.settings.developers.webhookEvents.ticketReplyUpdated.description',
    defaultMessage: 'When a public reply on a ticket thread is edited',
  },
  'ticket.reply_deleted': {
    id: 'admin.settings.developers.webhookEvents.ticketReplyDeleted.description',
    defaultMessage: 'When a public reply on a ticket thread is deleted',
  },
  'ticket.attachment_added': {
    id: 'admin.settings.developers.webhookEvents.ticketAttachmentAdded.description',
    defaultMessage: 'When a file is added to a public reply already sent on a ticket thread',
  },
  'ticket.attachment_removed': {
    id: 'admin.settings.developers.webhookEvents.ticketAttachmentRemoved.description',
    defaultMessage: 'When a file is removed from a public reply already sent on a ticket thread',
  },
})

/** What an event means, or nothing for one the page has no words for. */
export function webhookEventDescription(intl: IntlShape, eventId: string): string | undefined {
  const message = (
    DESCRIPTIONS as Record<string, (typeof DESCRIPTIONS)[keyof typeof DESCRIPTIONS]>
  )[eventId]
  return message ? intl.formatMessage(message) : undefined
}
