/**
 * A monitor alert as every team surface tells it: the bell, the Down alert
 * email and the chat integrations. Client-safe and pure; the reader that
 * fills one in lives in the status domain (status.monitor-alert.ts).
 *
 * - **One name per stage**: before Post every surface uses the monitor's
 *   Friendly name; once posted, the incident's public title. An Up alert
 *   always names the monitor.
 * - **One deadline line**: "Posts in 5 min, at 09:51, unless someone acts",
 *   shown only while a Not posted incident will post with no person.
 * - **Links, never actions**: every action is a link to the incident page in
 *   the admin. A link opens the page and posts nothing, since mail scanners
 *   and chat previews follow links.
 */
import type { StatusComponentStatus, StatusPostBlockedReason } from '@/lib/server/db'

/** The team events a monitor alert is told for. */
export const MONITOR_ALERT_EVENT_TYPES = [
  'status.monitor_down',
  'status.monitor_up',
  'status.monitor_posted',
  'status.monitor_auto_posted',
  'status.monitor_post_blocked',
  'status.monitor_flap_damped',
  'status.monitor_cert_expiring',
] as const

export type MonitorAlertEventType = (typeof MONITOR_ALERT_EVENT_TYPES)[number]

export function isMonitorAlertEvent(type: string): type is MonitorAlertEventType {
  return (MONITOR_ALERT_EVENT_TYPES as readonly string[]).includes(type)
}

export type MonitorAlertKind =
  'down' | 'up' | 'posted' | 'auto_posted' | 'post_blocked' | 'flap_damped' | 'cert_expiring'

export const MONITOR_ALERT_KIND: Record<MonitorAlertEventType, MonitorAlertKind> = {
  'status.monitor_down': 'down',
  'status.monitor_up': 'up',
  'status.monitor_posted': 'posted',
  'status.monitor_auto_posted': 'auto_posted',
  'status.monitor_post_blocked': 'post_blocked',
  'status.monitor_flap_damped': 'flap_damped',
  'status.monitor_cert_expiring': 'cert_expiring',
}

/**
 * The chat event type a monitor event is routed by. A channel picks Down
 * alerts or Up alerts; what follows a Down alert (posted, held back, switched
 * to Confirm first) and a certificate expiry warning go where the Down alert
 * went.
 */
export function monitorAlertRoutingType(type: string): string {
  if (!isMonitorAlertEvent(type) || type === 'status.monitor_up') return type
  return 'status.monitor_down'
}

/**
 * Which recipient setting an alert follows: Up alerts for a recovery, Down
 * alerts otherwise (a certificate expiry warning included).
 */
export function monitorAlertAudience(kind: MonitorAlertKind): 'down' | 'up' {
  return kind === 'up' ? 'up' : 'down'
}

/** Why the unattended post guard held an incident back for good, until a person acts. */
export const LASTING_HOLD_REASONS = ['never_up', 'not_verifiable'] as const

/**
 * Whether a Not posted incident held back for this reason can still post by
 * itself while the monitor stays down: the sweep tries it again each minute
 * and it posts once the checks pass. Only then does Snooze mean anything, so
 * it is offered and accepted only then.
 *
 * The others wait for a person: never Up or no fresh check (the sweep stops
 * trying), and a monitor that was paused, deleted, hidden, made manual or
 * given another check since it went down.
 */
const HOLD_CLEARS_BY_ITSELF: Record<StatusPostBlockedReason, boolean> = {
  maintenance: true,
  source_unavailable: true,
  check_passed: true,
  not_checked: true,
  alert_stale: true,
  never_up: false,
  not_verifiable: false,
  paused: false,
  deleted: false,
  hidden: false,
  not_monitored: false,
  config_changed: false,
}

/** Whether Snooze applies to a Not posted incident with this hold, or none. */
export function canSnoozeHold(reason: StatusPostBlockedReason | null): boolean {
  return reason === null || HOLD_CLEARS_BY_ITSELF[reason]
}

export interface MonitorAlert {
  kind: MonitorAlertKind
  componentId: string
  downtimeId: string | null
  /** The name this stage uses: the Friendly name, or the public title once posted (never for Up). */
  name: string
  friendlyName: string
  /** The posted incident's public title; null while Not posted. */
  incidentTitle: string | null
  posted: boolean
  hidden: boolean
  /** First failed check, ISO. */
  startedAt: string | null
  /** When Down was confirmed, ISO. */
  confirmedAt: string | null
  /** When it posts with no person, ISO; null when nothing will post unattended. */
  postAt: string | null
  /** Not Up once since it was set up or its check changed: never posts unattended. */
  neverUp: boolean
  rootCause: string | null
  /** The public status visitors see for the monitor now; null when hidden. */
  statusPageShows: StatusComponentStatus | null
  /** What visitors would read once it posts; null when hidden or posted. */
  ifPosted: { status: StatusComponentStatus; title: string } | null
  /** When it was posted, ISO. */
  postedAt: string | null
  /** Who posted it; null when it posted with no person. */
  postedByName: string | null
  emailed: boolean
  emailCapReached: boolean
  reopened: boolean
  pastIncident: boolean
  /** Why the unattended post guard held it back. */
  blockedReason: string | null
  /** When it came back Up, ISO. */
  endedAt: string | null
  /** For an Up on a posted incident: whether it resolved on its own. */
  incidentResolved: boolean | null
  autoPosts: number | null
  windowMinutes: number | null
  /** For a certificate expiry warning: when it expires, ISO, and the whole days left. */
  certExpiresAt: string | null
  certDaysLeft: number | null
  /** The incident page in the admin, a path. */
  path: string
  /** The group whose shared incident it is part of; null for a monitor's own incident. */
  group?: string | null
  /** A Down after another monitor of its group went Down: a follow-up to that alert. */
  alsoDown?: boolean
}

/** The admin page of a monitor's incident, posted or not, by its downtime. */
export function monitorIncidentPath(downtimeId: string): string {
  return `/admin/status/incidents/${downtimeId}`
}

/** The admin page of a monitor. */
export function monitorPath(componentId: string): string {
  return `/admin/status/monitors/${componentId}`
}

/**
 * Whether the deadline line still applies: a time to post that has passed
 * (read late, or Post automatically, which posts on the sweep's next tick)
 * reads as plain Not posted rather than counting down from a minute for ever.
 */
export function deadlineAhead(postAt: string | null, now: Date): postAt is string {
  return postAt !== null && Date.parse(postAt) > now.getTime()
}

/** Whole minutes from `now` until `at`, at least 1. */
export function minutesUntil(at: Date, now: Date): number {
  return Math.max(1, Math.ceil((at.getTime() - now.getTime()) / 60_000))
}

/** Whole minutes between two instants, at least 1. */
export function minutesBetween(from: string, to: string): number {
  return Math.max(1, Math.round((Date.parse(to) - Date.parse(from)) / 60_000))
}

/** "23 min" or "2 h 5 min". */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

/** "09:51 UTC". */
export function utcClock(iso: string): string {
  return `${new Date(iso).toISOString().slice(11, 16)} UTC`
}

/** The deadline line, in English: "Posts in 5 min, at 09:51, unless someone acts". */
export function deadlineLine(postAt: string, now: Date, clock: (iso: string) => string): string {
  return `Posts in ${minutesUntil(new Date(postAt), now)} min, at ${clock(postAt)}, unless someone acts`
}

/** What an alert's English title says, the first line on every surface. */
export function monitorAlertHeadline(alert: MonitorAlert): string {
  switch (alert.kind) {
    case 'down':
      return alert.alsoDown ? `Also down: ${alert.name}` : `Down: ${alert.name}`
    case 'up':
      return `Up again: ${alert.name}`
    case 'posted':
    case 'auto_posted':
      return `Posted: ${alert.name}`
    case 'post_blocked':
      return `Could not verify, not posted: ${alert.name}`
    case 'flap_damped':
      return `Switched to Confirm first: ${alert.name}`
    case 'cert_expiring':
      return `Certificate expiring: ${alert.name}`
  }
}

/** "9 Dec 2026", in UTC. */
export function utcDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

/**
 * The line under the title, in English: where the incident stands. `clock`
 * formats a time (UTC for email and chat).
 */
export function monitorAlertStatusLine(
  alert: MonitorAlert,
  now: Date,
  clock: (iso: string) => string
): string {
  switch (alert.kind) {
    case 'down': {
      if (alert.hidden) return 'Hidden: alerts only, never on the status page'
      if (alert.posted && alert.postedAt) return `Posted at ${clock(alert.postedAt)}`
      if (alert.neverUp) return 'Not posted. Down since it was set up; check its settings'
      if (deadlineAhead(alert.postAt, now)) {
        return `Not posted. ${deadlineLine(alert.postAt, now, clock)}`
      }
      return 'Not posted'
    }
    case 'up': {
      const parts = [alert.endedAt ? `Up again at ${clock(alert.endedAt)}` : 'Up again']
      if (alert.incidentResolved === true) parts.push('Resolved automatically')
      if (alert.incidentResolved === false) parts.push('The incident is still open')
      if (alert.startedAt && alert.endedAt) {
        parts.push(`Down ${formatMinutes(minutesBetween(alert.startedAt, alert.endedAt))}`)
      }
      return parts.join(' · ')
    }
    case 'posted':
    case 'auto_posted': {
      const at = alert.postedAt ? ` at ${clock(alert.postedAt)}` : ''
      const who =
        alert.kind === 'auto_posted'
          ? `Posted automatically${at}`
          : alert.postedByName
            ? `Posted by ${alert.postedByName}${at}`
            : `Posted${at}`
      const parts = [alert.pastIncident ? `${who} as a past incident` : who]
      if (alert.reopened) parts.push('the issue has returned')
      if (alert.emailed) parts.push('subscribers emailed')
      else if (alert.emailCapReached) parts.push('not emailed, the daily email limit was reached')
      return parts.join(' · ')
    }
    case 'post_blocked':
      return (LASTING_HOLD_REASONS as readonly string[]).includes(alert.blockedReason ?? '')
        ? 'It will not post without a person. Post it yourself if this is a real outage.'
        : 'The check could not be verified, so nothing was posted. It tries again next minute.'
    case 'flap_damped':
      return `It posted ${alert.autoPosts ?? 3} times in ${alert.windowMinutes ?? 60} minutes, so it now waits for someone to post it.`
    case 'cert_expiring': {
      const days = alert.certDaysLeft ?? 0
      const left = days === 1 ? 'in 1 day' : `in ${days} days`
      return alert.certExpiresAt
        ? `The certificate expires ${left}, on ${utcDate(alert.certExpiresAt)}. Renew it before then.`
        : `The certificate expires ${left}. Renew it before then.`
    }
  }
}
