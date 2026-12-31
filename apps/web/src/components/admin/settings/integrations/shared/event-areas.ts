import type { NotificationChannel } from './notification-channel-router'

export const eventAreas = ['feedback', 'support', 'status', 'changelog'] as const
export function eventArea(id: string) {
  if (id.startsWith('status.')) return 'status'
  if (id.startsWith('changelog.')) return 'changelog'
  if (id.startsWith('conversation.') || id.startsWith('message.')) return 'support'
  return 'feedback'
}

// A channel write replaces its complete event list, including other sections.
export function channelUpdate(
  channel: NotificationChannel,
  eventType: string,
  enabled: boolean
): NotificationChannel {
  const events = channel.events.some((event) => event.eventType === eventType)
    ? channel.events.map((event) => (event.eventType === eventType ? { ...event, enabled } : event))
    : [...channel.events, { eventType, enabled }]
  return { ...channel, events }
}
