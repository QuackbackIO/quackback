/**
 * The webhook events' names in the teammate's language, keyed by event id.
 * The server's `WEBHOOK_EVENT_CONFIG` keeps the English the API and MCP
 * describe them with; an id without words here shows as the id.
 */
import { defineMessages, type IntlShape } from 'react-intl'

const LABELS = defineMessages({
  'post.created': {
    id: 'admin.settings.developers.webhookEvents.postCreated.label',
    defaultMessage: 'New Post Created',
  },
  'post.status_changed': {
    id: 'admin.settings.developers.webhookEvents.postStatusChanged.label',
    defaultMessage: 'Post Status Changed',
  },
  'post.updated': {
    id: 'admin.settings.developers.webhookEvents.postUpdated.label',
    defaultMessage: 'Post Updated',
  },
  'post.deleted': {
    id: 'admin.settings.developers.webhookEvents.postDeleted.label',
    defaultMessage: 'Post Deleted',
  },
  'post.restored': {
    id: 'admin.settings.developers.webhookEvents.postRestored.label',
    defaultMessage: 'Post Restored',
  },
  'post.merged': {
    id: 'admin.settings.developers.webhookEvents.postMerged.label',
    defaultMessage: 'Post Merged',
  },
  'post.unmerged': {
    id: 'admin.settings.developers.webhookEvents.postUnmerged.label',
    defaultMessage: 'Post Unmerged',
  },
  'post.voted': {
    id: 'admin.settings.developers.webhookEvents.postVoted.label',
    defaultMessage: 'Post Voted',
  },
  'post.mentioned': {
    id: 'admin.settings.developers.webhookEvents.postMentioned.label',
    defaultMessage: 'Post Mention',
  },
  'post.owner_assigned': {
    id: 'admin.settings.developers.webhookEvents.postOwnerAssigned.label',
    defaultMessage: 'Post Owner Assigned',
  },
  'comment.created': {
    id: 'admin.settings.developers.webhookEvents.commentCreated.label',
    defaultMessage: 'New Comment',
  },
  'comment.updated': {
    id: 'admin.settings.developers.webhookEvents.commentUpdated.label',
    defaultMessage: 'Comment Updated',
  },
  'comment.deleted': {
    id: 'admin.settings.developers.webhookEvents.commentDeleted.label',
    defaultMessage: 'Comment Deleted',
  },
  'changelog.published': {
    id: 'admin.settings.developers.webhookEvents.changelogPublished.label',
    defaultMessage: 'Changelog Published',
  },
  'status.incident_created': {
    id: 'admin.settings.developers.webhookEvents.statusIncidentCreated.label',
    defaultMessage: 'Incident Created',
  },
  'status.incident_updated': {
    id: 'admin.settings.developers.webhookEvents.statusIncidentUpdated.label',
    defaultMessage: 'Incident Updated',
  },
  'status.maintenance_scheduled': {
    id: 'admin.settings.developers.webhookEvents.statusMaintenanceScheduled.label',
    defaultMessage: 'Maintenance Scheduled',
  },
  'status.maintenance_started': {
    id: 'admin.settings.developers.webhookEvents.statusMaintenanceStarted.label',
    defaultMessage: 'Maintenance Started',
  },
  'status.maintenance_completed': {
    id: 'admin.settings.developers.webhookEvents.statusMaintenanceCompleted.label',
    defaultMessage: 'Maintenance Completed',
  },
  'status.component_changed': {
    id: 'admin.settings.developers.webhookEvents.statusComponentChanged.label',
    defaultMessage: 'Component Status Changed',
  },
  'status.monitor_down': {
    id: 'admin.settings.developers.webhookEvents.statusMonitorDown.label',
    defaultMessage: 'Monitor Down',
  },
  'status.monitor_up': {
    id: 'admin.settings.developers.webhookEvents.statusMonitorUp.label',
    defaultMessage: 'Monitor Up',
  },
  'status.monitor_cert_expiring': {
    id: 'admin.settings.developers.webhookEvents.statusMonitorCertExpiring.label',
    defaultMessage: 'Monitor Certificate Expiring',
  },
  'conversation.created': {
    id: 'admin.settings.developers.webhookEvents.conversationCreated.label',
    defaultMessage: 'Conversation Created',
  },
  'conversation.status_changed': {
    id: 'admin.settings.developers.webhookEvents.conversationStatusChanged.label',
    defaultMessage: 'Conversation Status Changed',
  },
  'conversation.assigned': {
    id: 'admin.settings.developers.webhookEvents.conversationAssigned.label',
    defaultMessage: 'Conversation Assigned',
  },
  'conversation.priority_changed': {
    id: 'admin.settings.developers.webhookEvents.conversationPriorityChanged.label',
    defaultMessage: 'Conversation Priority Changed',
  },
  'conversation.attribute_changed': {
    id: 'admin.settings.developers.webhookEvents.conversationAttributeChanged.label',
    defaultMessage: 'Conversation Attribute Changed',
  },
  'conversation.csat_submitted': {
    id: 'admin.settings.developers.webhookEvents.conversationCsatSubmitted.label',
    defaultMessage: 'CSAT Submitted',
  },
  'conversation.csat_changed': {
    id: 'admin.settings.developers.webhookEvents.conversationCsatChanged.label',
    defaultMessage: 'CSAT Changed',
  },
  'conversation.csat_comment_added': {
    id: 'admin.settings.developers.webhookEvents.conversationCsatCommentAdded.label',
    defaultMessage: 'CSAT Comment Added',
  },
  'assistant.handed_off': {
    id: 'admin.settings.developers.webhookEvents.assistantHandedOff.label',
    defaultMessage: 'Assistant Handed Off',
  },
  'assistant.resolved': {
    id: 'admin.settings.developers.webhookEvents.assistantResolved.label',
    defaultMessage: 'Assistant Resolved',
  },
  'article.translation_published': {
    id: 'admin.settings.developers.webhookEvents.articleTranslationPublished.label',
    defaultMessage: 'Article Translation Published',
  },
  'article.translation_updated': {
    id: 'admin.settings.developers.webhookEvents.articleTranslationUpdated.label',
    defaultMessage: 'Article Translation Updated',
  },
  'article.translation_needs_update': {
    id: 'admin.settings.developers.webhookEvents.articleTranslationNeedsUpdate.label',
    defaultMessage: 'Article Translation Needs Update',
  },
  'article.translation_update_ready': {
    id: 'admin.settings.developers.webhookEvents.articleTranslationUpdateReady.label',
    defaultMessage: 'Article Translation Update Ready',
  },
  'conversation.note_mentioned': {
    id: 'admin.settings.developers.webhookEvents.conversationNoteMentioned.label',
    defaultMessage: 'Note Mention',
  },
  'conversation.customer_unresponsive': {
    id: 'admin.settings.developers.webhookEvents.conversationCustomerUnresponsive.label',
    defaultMessage: 'Customer Unresponsive',
  },
  'conversation.teammate_unresponsive': {
    id: 'admin.settings.developers.webhookEvents.conversationTeammateUnresponsive.label',
    defaultMessage: 'Teammate Unresponsive',
  },
  'sla.approaching_breach': {
    id: 'admin.settings.developers.webhookEvents.slaApproachingBreach.label',
    defaultMessage: 'SLA Approaching Breach',
  },
  'sla.breached': {
    id: 'admin.settings.developers.webhookEvents.slaBreached.label',
    defaultMessage: 'SLA Breached',
  },
  'message.created': {
    id: 'admin.settings.developers.webhookEvents.messageCreated.label',
    defaultMessage: 'New Message',
  },
  'message.note_created': {
    id: 'admin.settings.developers.webhookEvents.messageNoteCreated.label',
    defaultMessage: 'Internal Note Added',
  },
  'message.deleted': {
    id: 'admin.settings.developers.webhookEvents.messageDeleted.label',
    defaultMessage: 'Message Deleted',
  },
  'message.updated': {
    id: 'admin.settings.developers.webhookEvents.messageUpdated.label',
    defaultMessage: 'Message Edited',
  },
  'ticket.created': {
    id: 'admin.settings.developers.webhookEvents.ticketCreated.label',
    defaultMessage: 'Ticket Created',
  },
  'ticket.status_changed': {
    id: 'admin.settings.developers.webhookEvents.ticketStatusChanged.label',
    defaultMessage: 'Ticket Status Changed',
  },
  'ticket.assigned': {
    id: 'admin.settings.developers.webhookEvents.ticketAssigned.label',
    defaultMessage: 'Ticket Assigned',
  },
  'ticket.replied': {
    id: 'admin.settings.developers.webhookEvents.ticketReplied.label',
    defaultMessage: 'Ticket Reply',
  },
  'ticket.note_added': {
    id: 'admin.settings.developers.webhookEvents.ticketNoteAdded.label',
    defaultMessage: 'Ticket Internal Note',
  },
  'ticket.external_status_changed': {
    id: 'admin.settings.developers.webhookEvents.ticketExternalStatusChanged.label',
    defaultMessage: 'Linked Issue Status Changed',
  },
  'ticket.due_changed': {
    id: 'admin.settings.developers.webhookEvents.ticketDueChanged.label',
    defaultMessage: 'Ticket Due Date Changed',
  },
  'ticket.due_soon': {
    id: 'admin.settings.developers.webhookEvents.ticketDueSoon.label',
    defaultMessage: 'Ticket Due Soon',
  },
  'ticket.overdue': {
    id: 'admin.settings.developers.webhookEvents.ticketOverdue.label',
    defaultMessage: 'Ticket Overdue',
  },
  'ticket.subscriber_added': {
    id: 'admin.settings.developers.webhookEvents.ticketSubscriberAdded.label',
    defaultMessage: 'Ticket Watcher Added',
  },
  'ticket.subscriber_removed': {
    id: 'admin.settings.developers.webhookEvents.ticketSubscriberRemoved.label',
    defaultMessage: 'Ticket Watcher Removed',
  },
  'post.subscriber_added': {
    id: 'admin.settings.developers.webhookEvents.postSubscriberAdded.label',
    defaultMessage: 'Post Subscriber Added',
  },
  'post.subscriber_removed': {
    id: 'admin.settings.developers.webhookEvents.postSubscriberRemoved.label',
    defaultMessage: 'Post Subscriber Removed',
  },
  'ticket.updated': {
    id: 'admin.settings.developers.webhookEvents.ticketUpdated.label',
    defaultMessage: 'Ticket Updated',
  },
  'ticket.priority_changed': {
    id: 'admin.settings.developers.webhookEvents.ticketPriorityChanged.label',
    defaultMessage: 'Ticket Priority Changed',
  },
  'ticket.reply_updated': {
    id: 'admin.settings.developers.webhookEvents.ticketReplyUpdated.label',
    defaultMessage: 'Ticket Reply Edited',
  },
  'ticket.reply_deleted': {
    id: 'admin.settings.developers.webhookEvents.ticketReplyDeleted.label',
    defaultMessage: 'Ticket Reply Deleted',
  },
  'ticket.attachment_added': {
    id: 'admin.settings.developers.webhookEvents.ticketAttachmentAdded.label',
    defaultMessage: 'Ticket Reply File Added',
  },
  'ticket.attachment_removed': {
    id: 'admin.settings.developers.webhookEvents.ticketAttachmentRemoved.label',
    defaultMessage: 'Ticket Reply File Removed',
  },
})

/** An event's name, or its id for one the page has no words for. */
export function webhookEventLabel(intl: IntlShape, eventId: string): string {
  const message = (LABELS as Record<string, (typeof LABELS)[keyof typeof LABELS]>)[eventId]
  return message ? intl.formatMessage(message) : eventId
}

/** The four events the webhooks list and the guide name in short. */
const SHORT_LABELS = defineMessages({
  'post.created': {
    id: 'admin.settings.developers.webhooks.eventPostCreated',
    defaultMessage: 'New post',
  },
  'post.status_changed': {
    id: 'admin.settings.developers.webhooks.eventStatusChanged',
    defaultMessage: 'Status changed',
  },
  'comment.created': {
    id: 'admin.settings.developers.webhooks.eventCommentCreated',
    defaultMessage: 'New comment',
  },
  'changelog.published': {
    id: 'admin.settings.developers.webhooks.eventChangelogPublished',
    defaultMessage: 'Changelog published',
  },
})

/** The short name of an event, or its id for the others. */
export function webhookEventShortLabel(intl: IntlShape, eventId: string): string {
  const message = (
    SHORT_LABELS as Record<string, (typeof SHORT_LABELS)[keyof typeof SHORT_LABELS]>
  )[eventId]
  return message ? intl.formatMessage(message) : eventId
}
