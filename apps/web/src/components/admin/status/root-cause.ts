/**
 * A monitor's stored root cause in the teammate's language. A downtime stores
 * its cause as the English of ROOT_CAUSE_TEXT (lib/shared/status-root-cause.ts),
 * which these messages word; any other text (an HTTP status, what an inbound
 * alert sent) shows as it is.
 */
import type { IntlShape, MessageDescriptor } from 'react-intl'

type Worded = { id: string; defaultMessage: string }

export const ROOT_CAUSE_MESSAGES = {
  timeout: { id: 'admin.status.monitors.cause.timeout', defaultMessage: 'Timed out' },
  dns: { id: 'admin.status.monitors.cause.dns', defaultMessage: 'Host not found' },
  connectionRefused: {
    id: 'admin.status.monitors.cause.refused',
    defaultMessage: 'Connection refused',
  },
  connection: { id: 'admin.status.monitors.cause.connection', defaultMessage: 'Connection failed' },
  tls: { id: 'admin.status.monitors.cause.tls', defaultMessage: 'Certificate problem' },
  tlsDetail: {
    id: 'admin.status.monitors.cause.tlsDetail',
    defaultMessage: 'Certificate problem ({detail})',
  },
  tlsHandshake: {
    id: 'admin.status.monitors.cause.tlsHandshake',
    defaultMessage: 'TLS handshake failed',
  },
  dnsNoRecords: {
    id: 'admin.status.monitors.cause.dnsNoRecords',
    defaultMessage: 'No records found',
  },
  dnsServer: { id: 'admin.status.monitors.cause.dnsServer', defaultMessage: 'DNS server failed' },
  dnsMismatch: {
    id: 'admin.status.monitors.cause.dnsMismatch',
    defaultMessage: 'Answer did not match',
  },
  keywordMissing: {
    id: 'admin.status.monitors.cause.keywordMissing',
    defaultMessage: 'Keyword not found',
  },
  keywordPresent: {
    id: 'admin.status.monitors.cause.keywordPresent',
    defaultMessage: 'Keyword found',
  },
  blocked: {
    id: 'admin.status.monitors.cause.blocked',
    defaultMessage: 'This address cannot be checked',
  },
  redirect: { id: 'admin.status.monitors.cause.redirect', defaultMessage: 'Redirect problem' },
  busy: { id: 'admin.status.monitors.cause.busy', defaultMessage: 'Not checked, try again' },
  invalid: {
    id: 'admin.status.monitors.cause.invalid',
    defaultMessage: 'The check settings are not valid',
  },
  heartbeatMissed: {
    id: 'admin.status.monitors.cause.heartbeatMissed',
    defaultMessage: 'No ping arrived within the period and grace period',
  },
  alertSaid: {
    id: 'admin.status.monitors.cause.alertSaid',
    defaultMessage: 'The alert said {state}',
  },
} as const satisfies Record<string, Worded>

/** A message with one `{value}` as a pattern for its stored text, with the value's name. */
function storedPattern(message: Worded): { re: RegExp; name: string } | null {
  const match = /\{(\w+)\}/.exec(message.defaultMessage)
  if (!match) return null
  const [before, after] = message.defaultMessage.split(match[0])
  const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return { re: new RegExp(`^${escape(before)}(.+)${escape(after)}$`), name: match[1] }
}

const WORDED: readonly Worded[] = Object.values(ROOT_CAUSE_MESSAGES)

/** Which of our messages a stored root cause is, with the value it carries; null when it is not one of ours. */
export function matchRootCause(
  stored: string
): { message: Worded; value?: { name: string; text: string } } | null {
  for (const message of WORDED) {
    const pattern = storedPattern(message)
    if (!pattern) {
      if (stored === message.defaultMessage) return { message }
      continue
    }
    const found = pattern.re.exec(stored)
    if (found) return { message, value: { name: pattern.name, text: found[1] } }
  }
  return null
}

/** A stored root cause in the teammate's language, or as it is when it is not one of ours. */
export function rootCauseLabel(intl: IntlShape, stored: string): string {
  const match = matchRootCause(stored)
  if (!match) return stored
  return intl.formatMessage(
    match.message as MessageDescriptor,
    match.value ? { [match.value.name]: match.value.text } : undefined
  )
}
