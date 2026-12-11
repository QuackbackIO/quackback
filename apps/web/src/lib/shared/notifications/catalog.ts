/**
 * Notification catalog
 *
 * Client-safe metadata describing every `NotificationType` — label, group,
 * and which settings surface(s) should render a row for it. Consumed by the
 * notification-preferences UI to render grouped, per-surface settings tabs.
 *
 * The `NotificationType` import is type-only and erased at compile time, so
 * importing it here does not pull the server domain module into the client
 * bundle.
 */
import type { NotificationType } from '@/lib/server/domains/notifications/notification.types'

export type NotificationChannel = 'inApp' | 'email' | 'push'

export const NOTIFICATION_CHANNELS: readonly NotificationChannel[] = ['inApp', 'email', 'push']

export type NotificationGroup = 'feedback' | 'support' | 'changelog'

export interface NotificationTypeMeta {
  type: NotificationType
  /** Short human label, e.g. "New comment". */
  label: string
  /** One-line description for settings rows. */
  description?: string
  group: NotificationGroup
  /** Which settings surface(s) show this row. */
  surfaces: ('admin' | 'portal')[]
  /**
   * The channels this type is actually delivered on, when not every one.
   * Settings render a switch only for these, so nobody toggles a channel that
   * nothing sends. Omitted means in-app and email.
   */
  channels?: readonly NotificationChannel[]
}

const EMAIL_ONLY: readonly NotificationChannel[] = ['email']
/** Types that only ring the bell: nothing sends an email for them. */
const IN_APP_ONLY: readonly NotificationChannel[] = ['inApp']

/** Whether a type is ever delivered on `channel`. */
export function deliversOn(meta: NotificationTypeMeta, channel: NotificationChannel): boolean {
  return meta.channels ? meta.channels.includes(channel) : true
}

export const NOTIFICATION_CATALOG: readonly NotificationTypeMeta[] = [
  // Feedback
  {
    type: 'post_status_changed',
    label: 'Status changed',
    description: 'A post you follow changes status',
    group: 'feedback',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'comment_created',
    label: 'New comment',
    description: 'Someone comments on a post you follow',
    group: 'feedback',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'post_mentioned',
    label: 'Mentioned in a post',
    description: 'Someone @-mentions you in a post',
    group: 'feedback',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'comment_mentioned',
    label: 'Mentioned in a comment',
    description: 'Someone @-mentions you in a comment',
    group: 'feedback',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'post_subscriber_added',
    label: 'Subscribed to a post',
    description: 'A teammate subscribes you to a post',
    group: 'feedback',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'post_moderated',
    label: 'Post reviewed',
    description: 'The team publishes or declines a post or comment you wrote',
    group: 'feedback',
    surfaces: ['portal'],
  },
  {
    type: 'post_owner_assigned',
    label: 'Post assigned',
    description: 'A post is assigned to you',
    group: 'feedback',
    surfaces: ['admin'],
    channels: IN_APP_ONLY,
  },
  // Support
  {
    type: 'chat_message',
    label: 'New message',
    description: 'A new message arrives in a conversation you follow',
    group: 'support',
    surfaces: ['admin'],
  },
  {
    type: 'conversation_assigned',
    label: 'Conversation assigned',
    description: 'A conversation is assigned to you or your team',
    group: 'support',
    surfaces: ['admin'],
  },
  {
    type: 'chat_mention',
    label: 'Mentioned in a conversation',
    description: 'Someone @-mentions you in a conversation',
    group: 'support',
    surfaces: ['admin'],
  },
  {
    type: 'assistant_handed_off',
    label: 'AI handed off to you',
    description: 'The AI assistant hands a conversation to the human inbox',
    group: 'support',
    surfaces: ['admin'],
    channels: IN_APP_ONLY,
  },
  {
    type: 'ticket_status_changed',
    label: 'Ticket status changed',
    description: 'A ticket you own changes status',
    group: 'support',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'ticket_assigned',
    label: 'Ticket assigned',
    description: 'A ticket is assigned to you or your team',
    group: 'support',
    surfaces: ['admin'],
  },
  {
    type: 'ticket_replied',
    label: 'Ticket replies',
    description: 'A ticket you follow receives a reply',
    group: 'support',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'ticket_note_added',
    label: 'Ticket internal notes',
    description: 'A ticket you follow gets an internal note',
    group: 'support',
    surfaces: ['admin'],
    channels: IN_APP_ONLY,
  },
  {
    type: 'ticket_external_status_changed',
    label: 'Linked issue updates',
    description: 'A tracker issue linked to a ticket you follow changes status',
    group: 'support',
    surfaces: ['admin'],
    channels: IN_APP_ONLY,
  },
  {
    type: 'ticket_subscriber_added',
    label: 'Added as a ticket watcher',
    description: 'A teammate adds you as a watcher on a ticket',
    group: 'support',
    surfaces: ['admin'],
  },
  {
    type: 'ticket_created',
    label: 'Ticket received',
    description: 'Confirmation when we receive your ticket',
    group: 'support',
    surfaces: ['portal'],
    channels: EMAIL_ONLY,
  },
  {
    type: 'ticket_due_soon',
    label: 'Ticket due soon',
    description: 'A ticket assigned to you or your team is due within 24 hours',
    group: 'support',
    surfaces: ['admin'],
  },
  {
    type: 'ticket_overdue',
    label: 'Ticket overdue',
    description: 'A ticket assigned to you or your team is past its due date',
    group: 'support',
    surfaces: ['admin'],
  },
  {
    type: 'sla_warning',
    label: 'SLA breach warning',
    description: 'An SLA clock you own is approaching breach',
    group: 'support',
    surfaces: ['admin'],
    channels: EMAIL_ONLY,
  },
  {
    type: 'sla_breach',
    label: 'SLA breached',
    description: 'An SLA clock you own has breached',
    group: 'support',
    surfaces: ['admin'],
    channels: EMAIL_ONLY,
  },
  {
    type: 'sending_domain_live',
    label: 'Sending domain verified',
    description: 'A sending domain is verified and ready to send',
    group: 'support',
    surfaces: ['admin'],
    channels: IN_APP_ONLY,
  },
  {
    type: 'sending_domain_needs_attention',
    label: 'Sending domain needs attention',
    description: 'A sending domain stops verifying, so its email comes from your default address',
    group: 'support',
    surfaces: ['admin'],
  },
  {
    type: 'domain_needs_attention',
    label: 'Domain needs attention',
    description: "A domain's verification record is missing, or it stopped verifying",
    group: 'support',
    surfaces: ['admin'],
  },
  // Changelog
  {
    type: 'changelog_published',
    label: 'Changelog published',
    description: 'A new changelog entry is published',
    group: 'changelog',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'status_incident',
    label: 'Status incident',
    description: 'A status incident or maintenance window is posted',
    group: 'changelog',
    surfaces: ['admin', 'portal'],
  },
  {
    type: 'status_monitor_alert',
    label: 'Monitor alerts',
    description: 'A monitor you get alerts for goes down, comes back up, or its incident is posted',
    group: 'changelog',
    surfaces: ['admin'],
  },
]

/** Filters the catalog down to the rows a given settings surface should render. */
export function catalogForSurface(surface: 'admin' | 'portal'): NotificationTypeMeta[] {
  return NOTIFICATION_CATALOG.filter((meta) => meta.surfaces.includes(surface))
}

/** Buckets catalog entries by group, e.g. for rendering grouped settings tabs. */
export function catalogByGroup(
  metas: readonly NotificationTypeMeta[] = NOTIFICATION_CATALOG
): Record<NotificationGroup, NotificationTypeMeta[]> {
  const grouped: Record<NotificationGroup, NotificationTypeMeta[]> = {
    feedback: [],
    support: [],
    changelog: [],
  }
  for (const meta of metas) {
    grouped[meta.group].push(meta)
  }
  return grouped
}
