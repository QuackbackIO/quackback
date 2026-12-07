import { createIntl } from 'react-intl'
import { describe, expect, it } from 'vitest'
import de from '@/locales/de.json'
import ar from '@/locales/ar.json'
import { probeRootCause } from '@/lib/server/domains/status/prober/prober-check'
import type { ProbeCause } from '@/lib/server/domains/status/monitor/probe-request'
import { HEARTBEAT_MISSED_ROOT_CAUSE } from '@/lib/server/domains/status/status.heartbeat'
import { ROOT_CAUSE_TEXT } from '@/lib/shared/status-root-cause'
import { ROOT_CAUSE_MESSAGES, rootCauseLabel } from '../root-cause'

const en = createIntl({ locale: 'en', onError: () => {} })
const german = createIntl({ locale: 'de', messages: de })
const arabic = createIntl({ locale: 'ar', messages: ar })

const CAUSES: ProbeCause[] = [
  'timeout',
  'dns',
  'connection_refused',
  'connection',
  'tls',
  'tls_handshake',
  'dns_no_records',
  'dns_server',
  'dns_mismatch',
  'keyword_missing',
  'keyword_present',
  'blocked_address',
  'blocked_port',
  'invalid_url',
  'invalid_request',
  'bad_redirect',
  'redirect_loop',
  'too_many_redirects',
  'busy',
]

/** What the prober stores for a failed check with this cause. */
function stored(cause: ProbeCause, detail?: string): string {
  return probeRootCause({ cause, detail } as Parameters<typeof probeRootCause>[0])!
}

describe('a stored root cause in the teammate language', () => {
  it('words exactly the causes the server stores', () => {
    expect(Object.keys(ROOT_CAUSE_MESSAGES).sort()).toEqual(Object.keys(ROOT_CAUSE_TEXT).sort())
    for (const [key, text] of Object.entries(ROOT_CAUSE_TEXT)) {
      expect(ROOT_CAUSE_MESSAGES[key as keyof typeof ROOT_CAUSE_MESSAGES].defaultMessage).toBe(text)
    }
  })

  it('keeps the stored English in English', () => {
    for (const cause of CAUSES) expect(rootCauseLabel(en, stored(cause))).toBe(stored(cause))
    expect(rootCauseLabel(en, HEARTBEAT_MISSED_ROOT_CAUSE)).toBe(HEARTBEAT_MISSED_ROOT_CAUSE)
  })

  it('words every cause the prober and a missed heartbeat store, in German and Arabic', () => {
    for (const text of [...CAUSES.map((cause) => stored(cause)), HEARTBEAT_MISSED_ROOT_CAUSE]) {
      expect(rootCauseLabel(german, text), text).not.toBe(text)
      // Protocol names (TLS, DNS) stay in Latin letters.
      expect(rootCauseLabel(arabic, text).replace(/\b(TLS|DNS)\b/g, ''), text).not.toMatch(
        /[A-Za-z]/
      )
    }
  })

  it('keeps a certificate detail and an alert state as they are', () => {
    const tls = rootCauseLabel(german, stored('tls', 'expired'))
    expect(tls).toContain('expired')
    expect(tls).toContain(de['admin.status.monitors.cause.tls'])
    expect(rootCauseLabel(german, 'The alert said critical')).toBe(
      de['admin.status.monitors.cause.alertSaid'].replace('{state}', 'critical')
    )
  })

  it('shows any other text as written: an HTTP status, what an alert sent', () => {
    expect(rootCauseLabel(german, 'HTTP 503')).toBe('HTTP 503')
    expect(rootCauseLabel(german, 'Disk usage above 90%')).toBe('Disk usage above 90%')
  })
})
