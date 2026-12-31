/**
 * What went wrong when a monitor failed, as a downtime stores it: English,
 * because the alert emails, the chat alerts and the API carry the cause as
 * written. The admin words a stored cause in the teammate's language from its
 * own messages for these (components/admin/status/root-cause.ts).
 */
export const ROOT_CAUSE_TEXT = {
  timeout: 'Timed out',
  dns: 'Host not found',
  connectionRefused: 'Connection refused',
  connection: 'Connection failed',
  tls: 'Certificate problem',
  tlsDetail: 'Certificate problem ({detail})',
  tlsHandshake: 'TLS handshake failed',
  dnsNoRecords: 'No records found',
  dnsServer: 'DNS server failed',
  dnsMismatch: 'Answer did not match',
  keywordMissing: 'Keyword not found',
  keywordPresent: 'Keyword found',
  blocked: 'This address cannot be checked',
  redirect: 'Redirect problem',
  busy: 'Not checked, try again',
  invalid: 'The check settings are not valid',
  heartbeatMissed: 'No ping arrived within the period and grace period',
  alertSaid: 'The alert said {state}',
} as const

/**
 * A stored cause with its one placeholder filled: `fillRootCause(ROOT_CAUSE_TEXT.alertSaid,
 * 'state', alert.state)`. The value goes in as given, so a value that holds a
 * replacement pattern (`$&`, `$'`) is stored as sent, not expanded.
 */
export function fillRootCause(text: string, name: string, value: string): string {
  return text.replace(`{${name}}`, () => value)
}
