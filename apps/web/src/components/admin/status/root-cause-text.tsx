/**
 * A stored root cause as the status screens draw it (see root-cause.ts for
 * the words): what an inbound alert sent is the workspace's text, so it reads
 * in its own direction inside the line around it.
 */
import type { ReactNode } from 'react'
import type { IntlShape, MessageDescriptor } from 'react-intl'
import { Written } from '@/components/shared/written'
import { ROOT_CAUSE_MESSAGES, matchRootCause, rootCauseLabel } from './root-cause'

/**
 * A stored root cause in the teammate's language. One that is not one of
 * ours (what an inbound alert sent, an HTTP status) shows as it is, and the
 * state an alert said shows as it sent it; both read as written.
 */
export function rootCauseText(intl: IntlShape, stored: string): ReactNode {
  const match = matchRootCause(stored)
  if (!match) return <Written>{stored}</Written>
  if (match.message === ROOT_CAUSE_MESSAGES.alertSaid && match.value) {
    return intl.formatMessage(match.message as MessageDescriptor, {
      [match.value.name]: <Written>{match.value.text}</Written>,
    })
  }
  return rootCauseLabel(intl, stored)
}
