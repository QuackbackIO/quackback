/**
 * A monitor alert as the chat integrations (Slack, Discord, Teams, ntfy) tell
 * it. These are team alerts: they reach only a channel a teammate chose for
 * Down alerts or Up alerts, never one set up for the public status events,
 * and they may name what visitors do not see (the Friendly name, a hidden
 * monitor, an incident that is not posted).
 *
 * Actions are links to the incident page in the admin: the integrations here
 * have no signed way to act from a message, and a link must never post,
 * snooze or dismiss when it is opened. Each link names the action it is for,
 * so the page can open on it.
 *
 * The reader itself loads the database stack, so it is imported only for a
 * monitor event.
 */
import type { EventData } from '@/lib/server/events/types'
import { STATUS_COMPONENT_STATUS_LABELS } from '@/lib/server/domains/status/status.labels'
import {
  isMonitorAlertEvent,
  monitorAlertHeadline,
  monitorAlertStatusLine,
  utcClock,
  type MonitorAlert,
  type MonitorAlertKind,
} from '@/lib/shared/status-monitor-alert'

export { isMonitorAlertEvent, monitorAlertHeadline }

const KIND_MARKS: Record<MonitorAlertKind, { emoji: string; tag: string }> = {
  down: { emoji: '🔴', tag: 'red_circle' },
  up: { emoji: '🟢', tag: 'green_circle' },
  posted: { emoji: '📣', tag: 'mega' },
  auto_posted: { emoji: '📣', tag: 'mega' },
  post_blocked: { emoji: '⚠️', tag: 'warning' },
  flap_damped: { emoji: '⏸️', tag: 'pause_button' },
  cert_expiring: { emoji: '🔒', tag: 'lock' },
}

export function monitorAlertEmoji(alert: MonitorAlert): string {
  return KIND_MARKS[alert.kind].emoji
}

export function monitorAlertTag(alert: MonitorAlert): string {
  return KIND_MARKS[alert.kind].tag
}

/** The alert's second line, in UTC unless a platform formats times itself. */
export function monitorAlertLine(
  alert: MonitorAlert,
  now: Date = new Date(),
  clock: (iso: string) => string = utcClock
): string {
  return monitorAlertStatusLine(alert, now, clock)
}

/**
 * Text from outside the team (an inbound alert's message becomes the root
 * cause) as plain text in Discord's markdown: every formatting character
 * escaped, so it can never render as a link, a mention or emphasis.
 */
export function escapeDiscordMarkdown(text: string): string {
  return text.replace(/[\\*_~`|>[\]()#<@:-]/g, (c) => `\\${c}`)
}

/**
 * The same for Teams cards, whose markdown has no escape: a zero-width space
 * after each formatting character breaks any link or emphasis it would make.
 */
export function plainTeamsText(text: string): string {
  return text.replace(/[*_~`|>[\]()#]/g, (c) => `${c}\u200b`)
}

/** The facts under a Down alert: Down since, Root cause, Status page shows, If posted. */
export function monitorAlertFields(
  alert: MonitorAlert,
  clock: (iso: string) => string = utcClock
): { label: string; value: string }[] {
  if (alert.kind !== 'down') return []
  const fields: { label: string; value: string }[] = []
  if (alert.startedAt) fields.push({ label: 'Down since', value: clock(alert.startedAt) })
  if (alert.rootCause) fields.push({ label: 'Root cause', value: alert.rootCause })
  fields.push({
    label: 'Status page shows',
    value: alert.statusPageShows
      ? STATUS_COMPONENT_STATUS_LABELS[alert.statusPageShows]
      : 'Hidden monitor',
  })
  if (alert.ifPosted) {
    fields.push({
      label: 'If posted',
      value: `${STATUS_COMPONENT_STATUS_LABELS[alert.ifPosted.status]} · ${alert.ifPosted.title}`,
    })
  }
  return fields
}

export interface MonitorAlertLink {
  label: string
  url: string
  primary?: boolean
}

/**
 * The links an alert offers. A Down alert that still waits on someone links
 * Post, Snooze and Not an outage (each opens the incident page on that
 * action), without Snooze for a monitor never Up, which does not post by
 * itself; every alert links the page itself.
 */
export function monitorAlertLinks(alert: MonitorAlert, rootUrl: string): MonitorAlertLink[] {
  const page = `${rootUrl.replace(/\/$/, '')}${alert.path}`
  const open = { label: 'Open in Quackback', url: page }
  if (alert.kind !== 'down' || alert.posted || alert.hidden) return [open]
  return [
    { label: 'Review and post', url: `${page}?action=post`, primary: true },
    ...(alert.neverUp ? [] : [{ label: 'Snooze', url: `${page}?action=snooze` }]),
    { label: 'Not an outage', url: `${page}?action=dismiss` },
    open,
  ]
}

/** Whether a delivery edits or threads on the channel's Down alert message. */
export function followsDownAlert(alert: MonitorAlert): 'edit' | 'thread' | null {
  if (alert.kind === 'posted' || alert.kind === 'auto_posted') return 'edit'
  if (alert.kind === 'up') return 'thread'
  return null
}

/**
 * The alert a chat hook posts for an event, or null: always null for an
 * event that is not a monitor event, for a monitor that no longer exists,
 * and for the first Up of a new monitor (nothing recovered).
 */
export async function monitorAlertFor(event: EventData): Promise<MonitorAlert | null> {
  if (!isMonitorAlertEvent(event.type)) return null
  const { loadMonitorAlert, isAlerting } =
    await import('@/lib/server/domains/status/status.monitor-alert')
  const alert = await loadMonitorAlert(event)
  return alert && isAlerting(alert) ? alert : null
}
