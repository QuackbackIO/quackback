/**
 * The words the Incidents screens share: the Post button's label, the
 * deadline line (one wording on every surface, shared with the Monitors
 * screens), refusals, why an unattended post is held, History outcomes and
 * activity lines.
 */
import type { ReactNode } from 'react'
import type { IntlShape } from 'react-intl'
import type { LocalDateFormatter } from '@/components/ui/local-date'
import type { StatusDowntimeActionResult } from '@/lib/client/mutations/status'
import { durationLabel } from '../monitors/monitor-labels'
import type { ActivityEntry, NotPostedOutcome } from './incident-model'
import { capitalized, writtenName } from '../written-parts'
import { rootCauseText } from '../root-cause-text'

export const TIME: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }

/** "Post and email 1,284", or "Post" when nobody would be emailed. */
export function postLabel(intl: IntlShape, emailCount: number): string {
  if (emailCount <= 0) {
    return intl.formatMessage({ id: 'admin.status.incidents.post', defaultMessage: 'Post' })
  }
  return intl.formatMessage(
    { id: 'admin.status.incidents.postAndEmail', defaultMessage: 'Post and email {count}' },
    { count: intl.formatNumber(emailCount) }
  )
}

export function snoozeLabel(intl: IntlShape, formatDate: LocalDateFormatter, until: Date): string {
  return intl.formatMessage(
    { id: 'admin.status.incidents.snoozeUntil', defaultMessage: 'Snooze until {time}' },
    { time: formatDate(until, TIME) }
  )
}

export function notAnOutageLabel(intl: IntlShape): string {
  return intl.formatMessage({
    id: 'admin.status.incidents.notAnOutage',
    defaultMessage: 'Not an outage',
  })
}

export function notPostedLabel(intl: IntlShape): string {
  return intl.formatMessage({
    id: 'admin.status.incidents.notPosted',
    defaultMessage: 'Not posted',
  })
}

/** "Checkout API health is down" (ongoing) or "... was down" (over), by the Friendly name. */
export function notPostedTitle(intl: IntlShape, name: string, ongoing: boolean): ReactNode {
  return ongoing
    ? intl.formatMessage(
        { id: 'admin.status.incidents.isDown', defaultMessage: '{name} is down' },
        { name: writtenName(name) }
      )
    : intl.formatMessage(
        { id: 'admin.status.incidents.wasDown', defaultMessage: '{name} was down' },
        { name: writtenName(name) }
      )
}

/** Why the unattended post guard is holding a Not posted incident back. */
export type Blocked =
  | 'paused'
  | 'deleted'
  | 'not_monitored'
  | 'config_changed'
  | 'hidden'
  | 'maintenance'
  | 'never_up'
  | 'source_unavailable'
  | 'check_passed'
  | 'not_checked'
  | 'not_verifiable'
  | 'alert_stale'

/** Why the unattended post guard is holding it back. */
export function blockedLabel(intl: IntlShape, reason: Blocked): string {
  switch (reason) {
    case 'alert_stale':
      return intl.formatMessage({
        id: 'admin.status.incidents.blocked.alertStale',
        defaultMessage:
          'The last alert is too old to post without a person. It posts if the tool alerts again.',
      })
    case 'never_up':
      return intl.formatMessage({
        id: 'admin.status.incidents.blocked.neverUp',
        defaultMessage: 'Down since it was set up; check its settings. It will not post by itself.',
      })
    case 'maintenance':
      return intl.formatMessage({
        id: 'admin.status.incidents.blocked.maintenance',
        defaultMessage:
          'Maintenance is running on this monitor. It posts once the maintenance ends, if it is still down.',
      })
    case 'paused':
    case 'deleted':
    case 'not_monitored':
    case 'config_changed':
    case 'hidden':
      return intl.formatMessage({
        id: 'admin.status.incidents.blocked.changed',
        defaultMessage: 'The monitor changed since it went Down. It will not post by itself.',
      })
    default:
      return intl.formatMessage({
        id: 'admin.status.incidents.blocked.unverified',
        defaultMessage: 'Could not verify, not posted. Checking again every minute.',
      })
  }
}

/**
 * The deadline line, "Posts in 5 min, at 09:51, unless someone acts.", or
 * why it is held back, or null when it never posts by itself.
 */
export function deadlineLine(
  intl: IntlShape,
  formatDate: LocalDateFormatter,
  d: { postAt: string | null; postBlockedReason: Blocked | null },
  now: number
): string | null {
  if (d.postBlockedReason) return blockedLabel(intl, d.postBlockedReason)
  if (!d.postAt) return null
  const at = Date.parse(d.postAt)
  if (at <= now) {
    return intl.formatMessage({
      id: 'admin.status.incidents.postingNow',
      defaultMessage: 'Posting now unless someone acts.',
    })
  }
  return intl.formatMessage(
    {
      id: 'admin.status.monitors.incident.deadline',
      defaultMessage: 'Posts in {duration}, at {time}, unless someone acts.',
    },
    { duration: durationLabel(intl, at - now), time: formatDate(new Date(at), TIME) }
  )
}

/** A refusal from the server in the person's words, with the time it posted when known. */
export function refusalLine(
  intl: IntlShape,
  formatDate: LocalDateFormatter,
  result: StatusDowntimeActionResult
): string | null {
  if (result.ok) return null
  switch (result.code) {
    case 'ALREADY_POSTED':
      return result.postedAt
        ? intl.formatMessage(
            {
              id: 'admin.status.incidents.refused.alreadyPostedAt',
              defaultMessage: 'Already posted at {time}.',
            },
            { time: formatDate(new Date(result.postedAt), TIME) }
          )
        : intl.formatMessage({
            id: 'admin.status.incidents.refused.alreadyPosted',
            defaultMessage: 'Already posted.',
          })
    case 'DISMISSED':
      return intl.formatMessage({
        id: 'admin.status.incidents.refused.dismissed',
        defaultMessage: 'Dismissed as Not an outage. Undo the dismissal first.',
      })
    case 'RECOVERED':
      return intl.formatMessage({
        id: 'admin.status.incidents.refused.recovered',
        defaultMessage: 'It recovered. You can post it as a past incident.',
      })
    case 'NOT_RECOVERED':
      return intl.formatMessage({
        id: 'admin.status.incidents.refused.notRecovered',
        defaultMessage: 'It is still down. Post it instead.',
      })
    case 'NOT_DISMISSED':
      return intl.formatMessage({
        id: 'admin.status.incidents.refused.notDismissed',
        defaultMessage: 'It is no longer dismissed.',
      })
    case 'HIDDEN':
      return intl.formatMessage({
        id: 'admin.status.incidents.refused.hidden',
        defaultMessage: 'The monitor is hidden, so there is nobody to tell.',
      })
    case 'INVALID_TIME':
      return intl.formatMessage({
        id: 'admin.status.incidents.refused.invalidTime',
        defaultMessage: 'Pick a time in the next 7 days.',
      })
    case 'HELD':
      return intl.formatMessage({
        id: 'admin.status.incidents.refused.held',
        defaultMessage: 'It does not post by itself, so there is nothing to snooze.',
      })
    case 'NOT_FOUND':
      return intl.formatMessage({
        id: 'admin.status.incidents.refused.notFound',
        defaultMessage: 'This incident no longer exists.',
      })
  }
}

/** What happened to a Not posted incident, for History: "recovered on its own". */
export function outcomeLabel(
  intl: IntlShape,
  outcome: NotPostedOutcome,
  dismissedByName: string | null
): ReactNode {
  switch (outcome) {
    case 'ongoing':
      return intl.formatMessage({
        id: 'admin.status.incidents.outcome.ongoing',
        defaultMessage: 'ongoing',
      })
    case 'recovered':
      return intl.formatMessage({
        id: 'admin.status.incidents.outcome.recovered',
        defaultMessage: 'recovered on its own',
      })
    case 'dismissed':
      return dismissedByName
        ? intl.formatMessage(
            {
              id: 'admin.status.incidents.outcome.dismissedBy',
              defaultMessage: 'dismissed by {name}',
            },
            { name: writtenName(dismissedByName) }
          )
        : intl.formatMessage({
            id: 'admin.status.incidents.outcome.dismissed',
            defaultMessage: 'dismissed as Not an outage',
          })
    case 'check_changed':
      return intl.formatMessage({
        id: 'admin.status.incidents.outcome.checkChanged',
        defaultMessage: 'ended when the check changed',
      })
    case 'paused':
      return intl.formatMessage({
        id: 'admin.status.incidents.outcome.paused',
        defaultMessage: 'ended when paused',
      })
    case 'deleted':
      return intl.formatMessage({
        id: 'admin.status.incidents.outcome.deleted',
        defaultMessage: 'ended when the monitor was deleted',
      })
    case 'posted':
      return intl.formatMessage({
        id: 'admin.status.incidents.outcome.posted',
        defaultMessage: 'posted',
      })
  }
}

export function snoozedByLine(
  intl: IntlShape,
  formatDate: LocalDateFormatter,
  name: string | null,
  until: string
): ReactNode {
  const time = formatDate(new Date(until), TIME)
  return name
    ? intl.formatMessage(
        {
          id: 'admin.status.incidents.snoozedBy',
          defaultMessage: 'snoozed by {name} until {time}',
        },
        { name: writtenName(name), time }
      )
    : intl.formatMessage(
        { id: 'admin.status.incidents.snoozedNoName', defaultMessage: 'snoozed until {time}' },
        { time }
      )
}

/** One line of a monitor incident's activity. */
export function activityLabel(
  intl: IntlShape,
  formatDate: LocalDateFormatter,
  entry: ActivityEntry
): ReactNode {
  switch (entry.kind) {
    case 'went_down':
      return entry.rootCause
        ? intl.formatMessage(
            {
              id: 'admin.status.incidents.activity.wentDownCause',
              defaultMessage: '{name} went Down: {cause}',
            },
            { name: writtenName(entry.name), cause: rootCauseText(intl, entry.rootCause) }
          )
        : intl.formatMessage(
            { id: 'admin.status.incidents.activity.wentDown', defaultMessage: '{name} went Down' },
            { name: writtenName(entry.name) }
          )
    case 'linked':
      return intl.formatMessage({
        id: 'admin.status.incidents.activity.linked',
        defaultMessage: 'First conversation linked from the inbox',
      })
    case 'replied':
      return intl.formatMessage(
        {
          id: 'admin.status.incidents.activity.replied',
          defaultMessage:
            '{count, plural, one {Replied to # linked conversation} other {Replied to # linked conversations}}',
        },
        { count: entry.count }
      )
    case 'confirmed':
      return intl.formatMessage({
        id: 'admin.status.incidents.activity.confirmed',
        defaultMessage: 'Confirmed Down, incident opened, not posted',
      })
    case 'snoozed':
      return capitalized(snoozedByLine(intl, formatDate, entry.by, entry.until))
    case 'dismissed':
      return entry.by
        ? intl.formatMessage(
            {
              id: 'admin.status.incidents.activity.dismissedBy',
              defaultMessage: 'Dismissed as Not an outage by {name}',
            },
            { name: writtenName(entry.by) }
          )
        : intl.formatMessage({
            id: 'admin.status.incidents.activity.dismissed',
            defaultMessage: 'Dismissed as Not an outage',
          })
    case 'posted':
      if (entry.auto) {
        return intl.formatMessage({
          id: 'admin.status.incidents.activity.autoPosted',
          defaultMessage: 'Nobody acted: auto-posted',
        })
      }
      return entry.by
        ? intl.formatMessage(
            {
              id: 'admin.status.incidents.activity.postedBy',
              defaultMessage: 'Posted by {name}',
            },
            { name: writtenName(entry.by) }
          )
        : intl.formatMessage({
            id: 'admin.status.incidents.activity.posted',
            defaultMessage: 'Posted',
          })
    case 'ended':
      if (entry.reason === 'recovered') {
        return intl.formatMessage(
          { id: 'admin.status.incidents.activity.upAgain', defaultMessage: '{name} is Up' },
          { name: writtenName(entry.name) }
        )
      }
      return capitalized(outcomeLabel(intl, entry.reason, null))
    case 'will_post':
      return intl.formatMessage({
        id: 'admin.status.incidents.activity.willPost',
        defaultMessage: 'Posts itself if nobody acts',
      })
    case 'alert':
      return alertSentLabel(intl, entry)
  }
}

const CHAT_NAMES: Record<string, string> = {
  slack: 'Slack',
  discord: 'Discord',
  teams: 'Microsoft Teams',
  ntfy: 'ntfy',
}

/** "Down alert sent to 3 teammates", "Down alert posted to Slack". */
function alertSentLabel(intl: IntlShape, entry: Extract<ActivityEntry, { kind: 'alert' }>): string {
  const alert =
    entry.alert === 'down'
      ? intl.formatMessage({
          id: 'admin.status.incidents.activity.alertDown',
          defaultMessage: 'Down alert',
        })
      : entry.alert === 'up'
        ? intl.formatMessage({
            id: 'admin.status.incidents.activity.alertUp',
            defaultMessage: 'Up alert',
          })
        : intl.formatMessage({
            id: 'admin.status.incidents.activity.alertOther',
            defaultMessage: 'Alert',
          })
  if (entry.via === 'team') {
    return intl.formatMessage(
      {
        id: 'admin.status.incidents.activity.alertTeam',
        defaultMessage: '{alert} sent to {count, plural, one {# teammate} other {# teammates}}',
      },
      { alert, count: entry.count }
    )
  }
  return intl.formatMessage(
    {
      id: 'admin.status.incidents.activity.alertChat',
      defaultMessage: '{alert} posted to {channel}',
    },
    { alert, channel: CHAT_NAMES[entry.via] ?? entry.via }
  )
}
