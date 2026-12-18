/**
 * The words for support conversations linked to an incident, shared by the
 * inbox sidebar and the incident page. Names follow the stage: the monitor's
 * Friendly name before Post ("Checkout API health is down"), the public title
 * after.
 */
import type { ReactNode } from 'react'
import type { IntlShape } from 'react-intl'
import type { LocalDateFormatter } from '@/components/ui/local-date'
import {
  COMPONENT_STATUS_LABEL,
  IMPACT_LABEL,
  LIFECYCLE_LABEL,
} from '@/components/portal/status/status-colors'
import type { LinkableIncident, LinkTargetSummary } from '@/lib/client/queries/status-links'
import { writtenName } from '../written-parts'

const TIME: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }
const DAY_TIME: Intl.DateTimeFormatOptions = {
  month: 'short',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
}

type Target = Pick<LinkTargetSummary, 'posted' | 'name'> & { end?: LinkTargetSummary['end'] }

/** The incident's name as the team reads it at this stage. */
export function linkedTargetName(intl: IntlShape, t: Target): ReactNode {
  if (t.posted) return writtenName(t.name)
  return t.end
    ? intl.formatMessage(
        { id: 'admin.status.incidents.wasDown', defaultMessage: '{name} was down' },
        { name: writtenName(t.name) }
      )
    : intl.formatMessage(
        { id: 'admin.status.incidents.isDown', defaultMessage: '{name} is down' },
        { name: writtenName(t.name) }
      )
}

/** "Major impact · Investigating", or "Not posted · Major outage if posted". */
export function linkedTargetStatus(
  intl: IntlShape,
  t: Pick<LinkableIncident, 'posted' | 'impact' | 'downStatus' | 'lifecycle'>
): string {
  if (t.posted) {
    return [
      t.impact ? intl.formatMessage(IMPACT_LABEL[t.impact]) : null,
      t.lifecycle ? intl.formatMessage(LIFECYCLE_LABEL[t.lifecycle]) : null,
    ]
      .filter(Boolean)
      .join(' · ')
  }
  return [
    intl.formatMessage({ id: 'admin.status.incidents.notPosted', defaultMessage: 'Not posted' }),
    t.downStatus
      ? intl.formatMessage(
          {
            id: 'admin.status.links.ifPosted',
            defaultMessage: '{status} if posted',
          },
          { status: intl.formatMessage(COMPONENT_STATUS_LABEL[t.downStatus]) }
        )
      : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** When it was posted, or how it ended. */
export function linkedTargetWhen(
  intl: IntlShape,
  formatDate: LocalDateFormatter,
  t: LinkTargetSummary
): string | null {
  if (t.end && t.endedAt) {
    const at = formatDate(new Date(t.endedAt), DAY_TIME)
    switch (t.end) {
      case 'resolved':
        return intl.formatMessage(
          { id: 'admin.status.links.resolvedAt', defaultMessage: 'Resolved {time}' },
          { time: at }
        )
      case 'recovered':
        return intl.formatMessage(
          { id: 'admin.status.links.recoveredAt', defaultMessage: 'Recovered on its own {time}' },
          { time: at }
        )
      case 'dismissed':
        return intl.formatMessage(
          {
            id: 'admin.status.links.dismissedAt',
            defaultMessage: 'Dismissed as Not an outage {time}',
          },
          { time: at }
        )
      default:
        return intl.formatMessage(
          { id: 'admin.status.links.endedAt', defaultMessage: 'Ended {time}' },
          { time: at }
        )
    }
  }
  if (t.postedAt) {
    return intl.formatMessage(
      { id: 'admin.status.links.postedAt', defaultMessage: 'Posted {time}' },
      { time: formatDate(new Date(t.postedAt), DAY_TIME) }
    )
  }
  return intl.formatMessage(
    { id: 'admin.status.links.downSince', defaultMessage: 'Down since {time}' },
    { time: formatDate(new Date(t.startedAt), TIME) }
  )
}

/** "3 conversations linked". */
export function linkedCountLabel(intl: IntlShape, count: number): string {
  return intl.formatMessage(
    {
      id: 'admin.status.links.linkedCount',
      defaultMessage: '{count, plural, one {# conversation linked} other {# conversations linked}}',
    },
    { count }
  )
}

/** Why a reply did not go out. */
export function replyErrorLabel(intl: IntlShape, error: string | null): string {
  switch (error) {
    case 'closed':
      return intl.formatMessage({
        id: 'admin.status.links.error.closed',
        defaultMessage: 'Skipped: the conversation was closed',
      })
    case 'author_unavailable':
      return intl.formatMessage({
        id: 'admin.status.links.error.author',
        defaultMessage: 'Not sent: the teammate it is sent as can no longer reply',
      })
    case 'not_visible':
      return intl.formatMessage({
        id: 'admin.status.links.error.notVisible',
        defaultMessage: 'Not sent: the teammate it is sent as cannot open this conversation',
      })
    case 'translation_failed':
      return intl.formatMessage({
        id: 'admin.status.links.error.translation',
        defaultMessage: "Not sent: it could not be translated into the customer's language",
      })
    default:
      return intl.formatMessage({
        id: 'admin.status.links.error.send',
        defaultMessage: 'Not sent: something went wrong',
      })
  }
}

/** Why a link that is still waiting gets no reply, or when it goes out; null while the incident is open. */
export function waitingLabel(intl: IntlShape, end: LinkTargetSummary['end']): string | null {
  if (end === null) return null
  if (end === 'recovered') {
    return intl.formatMessage({
      id: 'admin.status.links.waitingRecovered',
      defaultMessage: 'The reply goes out 10 minutes after recovery, unless it goes down again',
    })
  }
  if (end === 'resolved') return null
  return intl.formatMessage({
    id: 'admin.status.links.noReplyEnded',
    defaultMessage: 'No reply: the incident ended without being resolved',
  })
}

/** Where one conversation's reply stands. */
export function replyStateLabel(
  intl: IntlShape,
  formatDate: LocalDateFormatter,
  link: { replyState: string; repliedAt: string | null; replyError: string | null },
  end: LinkTargetSummary['end'] = null
): string {
  switch (link.replyState) {
    case 'sent':
      return link.repliedAt
        ? intl.formatMessage(
            { id: 'admin.status.links.repliedAt', defaultMessage: 'Replied {time}' },
            { time: formatDate(new Date(link.repliedAt), DAY_TIME) }
          )
        : intl.formatMessage({ id: 'admin.status.links.replied', defaultMessage: 'Replied' })
    case 'failed':
    case 'skipped':
      return replyErrorLabel(intl, link.replyError)
    case 'sending':
      return intl.formatMessage({ id: 'admin.status.links.sending', defaultMessage: 'Sending' })
    default:
      if (end === 'resolved') {
        return intl.formatMessage({ id: 'admin.status.links.sending', defaultMessage: 'Sending' })
      }
      return (
        waitingLabel(intl, end) ??
        intl.formatMessage({
          id: 'admin.status.links.waiting',
          defaultMessage: 'Reply waits for the incident to resolve',
        })
      )
  }
}

/** The words for a link refusal. */
export function linkRefusalLabel(
  intl: IntlShape,
  refusal: { reason: string; name?: string }
): string {
  switch (refusal.reason) {
    case 'linked_elsewhere':
      return intl.formatMessage(
        {
          id: 'admin.status.links.refused.elsewhere',
          defaultMessage: 'Already linked to {name}. Unlink it first.',
        },
        { name: refusal.name ?? '' }
      )
    case 'not_open':
      return intl.formatMessage({
        id: 'admin.status.links.refused.notOpen',
        defaultMessage: 'That incident is over. Pick an open one.',
      })
    case 'already_replied':
      return intl.formatMessage({
        id: 'admin.status.links.refused.replied',
        defaultMessage: 'The reply already went out, so the link stays.',
      })
    case 'invalid_reply':
      return intl.formatMessage({
        id: 'admin.status.links.refused.invalidReply',
        defaultMessage: 'Write a reply first.',
      })
    default:
      return intl.formatMessage({
        id: 'admin.status.links.refused.notFound',
        defaultMessage: 'That incident is no longer there.',
      })
  }
}
