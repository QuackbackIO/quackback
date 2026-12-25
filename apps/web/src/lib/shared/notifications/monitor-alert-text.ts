/**
 * A monitor alert's bell row in the reader's language and local time: the
 * same words as the English the server stored (status-monitor-alert.ts),
 * worded from the alert itself.
 */
import type { IntlShape } from 'react-intl'
import {
  LASTING_HOLD_REASONS,
  deadlineAhead,
  minutesBetween,
  minutesUntil,
  type MonitorAlert,
} from '@/lib/shared/status-monitor-alert'
import type { NotificationText } from './notification-text'

const ID = 'portal.notifications.text.monitorAlert'

export function monitorAlertText(
  alert: MonitorAlert,
  intl: IntlShape,
  now: Date = new Date()
): NotificationText {
  const name = alert.name
  const time = (iso: string) => intl.formatTime(iso, { hour: '2-digit', minute: '2-digit' })
  const join = (parts: (string | null)[]) => parts.filter(Boolean).join(' · ')

  switch (alert.kind) {
    case 'down': {
      const title = alert.alsoDown
        ? intl.formatMessage(
            { id: `${ID}.alsoDown`, defaultMessage: 'Also down: {name}' },
            { name }
          )
        : intl.formatMessage({ id: `${ID}.down`, defaultMessage: 'Down: {name}' }, { name })
      let body: string
      if (alert.hidden) {
        body = intl.formatMessage({
          id: `${ID}.hidden`,
          defaultMessage: 'Hidden: alerts only, never on the status page',
        })
      } else if (alert.posted && alert.postedAt) {
        body = intl.formatMessage(
          { id: `${ID}.postedAt`, defaultMessage: 'Posted at {time}' },
          { time: time(alert.postedAt) }
        )
      } else if (alert.neverUp) {
        body = intl.formatMessage({
          id: `${ID}.neverUp`,
          defaultMessage: 'Not posted. Down since it was set up; check its settings',
        })
      } else if (deadlineAhead(alert.postAt, now)) {
        body = intl.formatMessage(
          {
            id: `${ID}.deadline`,
            defaultMessage: 'Not posted. Posts in {minutes} min, at {time}, unless someone acts',
          },
          { minutes: minutesUntil(new Date(alert.postAt), now), time: time(alert.postAt) }
        )
      } else {
        body = intl.formatMessage({ id: `${ID}.notPosted`, defaultMessage: 'Not posted' })
      }
      return { title, body }
    }
    case 'up': {
      const title = intl.formatMessage(
        { id: `${ID}.up`, defaultMessage: 'Up again: {name}' },
        { name }
      )
      const down =
        alert.startedAt && alert.endedAt
          ? intl.formatMessage(
              { id: `${ID}.downFor`, defaultMessage: 'Down {minutes} min' },
              { minutes: minutesBetween(alert.startedAt, alert.endedAt) }
            )
          : null
      const resolution =
        alert.incidentResolved === true
          ? intl.formatMessage({
              id: `${ID}.resolvedAutomatically`,
              defaultMessage: 'Resolved automatically',
            })
          : alert.incidentResolved === false
            ? intl.formatMessage({
                id: `${ID}.stillOpen`,
                defaultMessage: 'The incident is still open',
              })
            : null
      return { title, body: join([down, resolution]) || null }
    }
    case 'posted':
    case 'auto_posted': {
      const title = intl.formatMessage(
        { id: `${ID}.posted`, defaultMessage: 'Posted: {name}' },
        { name }
      )
      const at = alert.postedAt ? time(alert.postedAt) : null
      let who: string | null = null
      if (alert.kind === 'auto_posted' && at) {
        who = intl.formatMessage(
          { id: `${ID}.postedAutomatically`, defaultMessage: 'Posted automatically at {time}' },
          { time: at }
        )
      } else if (alert.pastIncident && alert.postedByName) {
        who = intl.formatMessage(
          { id: `${ID}.postedPast`, defaultMessage: 'Posted as a past incident by {person}' },
          { person: alert.postedByName }
        )
      } else if (alert.postedByName && at) {
        who = intl.formatMessage(
          { id: `${ID}.postedBy`, defaultMessage: 'Posted by {person} at {time}' },
          { person: alert.postedByName, time: at }
        )
      } else if (at) {
        who = intl.formatMessage(
          { id: `${ID}.postedAt`, defaultMessage: 'Posted at {time}' },
          { time: at }
        )
      }
      const returned = alert.reopened
        ? intl.formatMessage({ id: `${ID}.reopened`, defaultMessage: 'The issue has returned' })
        : null
      const email = alert.emailed
        ? intl.formatMessage({ id: `${ID}.emailed`, defaultMessage: 'Subscribers emailed' })
        : alert.emailCapReached
          ? intl.formatMessage({
              id: `${ID}.emailCapReached`,
              defaultMessage: 'Not emailed: the daily email limit was reached',
            })
          : null
      return { title, body: join([who, returned, email]) || null }
    }
    case 'post_blocked': {
      const title = intl.formatMessage(
        { id: `${ID}.postBlocked`, defaultMessage: 'Could not verify, not posted: {name}' },
        { name }
      )
      const lasting = (LASTING_HOLD_REASONS as readonly string[]).includes(
        alert.blockedReason ?? ''
      )
      const body = lasting
        ? intl.formatMessage({
            id: `${ID}.needsPerson`,
            defaultMessage:
              'It will not post without a person. Post it yourself if this is a real outage.',
          })
        : intl.formatMessage({
            id: `${ID}.retrying`,
            defaultMessage:
              'The check could not be verified, so nothing was posted. It tries again next minute.',
          })
      return { title, body }
    }
    case 'flap_damped':
      return {
        title: intl.formatMessage(
          { id: `${ID}.flapDamped`, defaultMessage: 'Switched to Confirm first: {name}' },
          { name }
        ),
        body: intl.formatMessage(
          {
            id: `${ID}.flapDampedBody`,
            defaultMessage:
              'It posted {count} times in {minutes} minutes, so it now waits for someone to post it.',
          },
          { count: alert.autoPosts ?? 3, minutes: alert.windowMinutes ?? 60 }
        ),
      }
    case 'cert_expiring':
      return {
        title: intl.formatMessage(
          { id: `${ID}.certExpiring`, defaultMessage: 'Certificate expiring: {name}' },
          { name }
        ),
        body: alert.certExpiresAt
          ? intl.formatMessage(
              {
                id: `${ID}.certExpiringBody`,
                defaultMessage:
                  'The certificate expires in {days, plural, one {# day} other {# days}}, on {date}. Renew it before then.',
              },
              {
                days: alert.certDaysLeft ?? 0,
                date: intl.formatDate(alert.certExpiresAt, { dateStyle: 'medium' }),
              }
            )
          : null,
      }
  }
}
