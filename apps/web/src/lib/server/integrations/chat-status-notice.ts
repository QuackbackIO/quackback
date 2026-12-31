/**
 * A status page event as the chat integrations (Slack, Discord, Teams, ntfy)
 * tell it: the notice's shape, how the builders mark one (an emoji per tone,
 * and its ntfy tag, which ntfy shows as that emoji), and the entry the hooks
 * call. The reader itself (`status-notice.ts`) loads the database stack, so it
 * is imported only for a status event.
 */
import type { EventData } from '@/lib/server/events/types'

export const STATUS_NOTICE_EVENT_TYPES = [
  'status.incident_created',
  'status.incident_updated',
  'status.maintenance_scheduled',
  'status.maintenance_started',
  'status.maintenance_completed',
  'status.component_changed',
] as const

export type StatusNoticeEventType = (typeof STATUS_NOTICE_EVENT_TYPES)[number]

export function isStatusNoticeEvent(type: string): type is StatusNoticeEventType {
  return (STATUS_NOTICE_EVENT_TYPES as readonly string[]).includes(type)
}

export type StatusNoticeTone = 'incident' | 'resolved' | 'update' | 'maintenance' | 'service'

export interface StatusNotice {
  tone: StatusNoticeTone
  /** What happened, e.g. "New incident" or "Maintenance started". */
  headline: string
  /** The incident's title, or the service's name. */
  title: string
  /** Lifecycle status, or a service's move ("Operational → Major outage"). */
  state: string
  /** Impact as display text; null for maintenance, services and no impact. */
  impact: string | null
  /** The update this event is about, as plain text. */
  update: string | null
  /** Affected services the public page shows. */
  services: string[]
  /** A maintenance window, as display text. */
  window: string | null
  /** Path on the status section: the incident's page, or the page itself. */
  path: string
}

const TONE_MARKS: Record<StatusNoticeTone, { emoji: string; tag: string }> = {
  incident: { emoji: '🚨', tag: 'rotating_light' },
  update: { emoji: '📝', tag: 'memo' },
  resolved: { emoji: '✅', tag: 'white_check_mark' },
  maintenance: { emoji: '🛠️', tag: 'hammer_and_wrench' },
  service: { emoji: '🔄', tag: 'arrows_counterclockwise' },
}

export function statusNoticeEmoji(notice: StatusNotice): string {
  return TONE_MARKS[notice.tone].emoji
}

export function statusNoticeTag(notice: StatusNotice): string {
  return TONE_MARKS[notice.tone].tag
}

/**
 * The notice a chat hook posts for an event, or null: always null for an
 * event that is not about the status page, and for one about something the
 * public page does not show.
 */
export async function statusNoticeFor(event: EventData): Promise<StatusNotice | null> {
  if (!isStatusNoticeEvent(event.type)) return null
  const { loadStatusNotice } = await import('./status-notice')
  return loadStatusNotice(event)
}
