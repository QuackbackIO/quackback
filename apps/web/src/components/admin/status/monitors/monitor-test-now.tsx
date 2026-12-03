/**
 * Test now's result as one inline line: "Up · 200 OK · 184 ms · certificate
 * valid 61 days", "Up · Connected · 12 ms" for a Port check, "Up ·
 * 203.0.113.10 · 8 ms" for a DNS check, or Down with what went wrong, or why
 * it did not run.
 */
import { useIntl, type IntlShape } from 'react-intl'
import type { useTestStatusMonitorNow } from '@/lib/client/mutations/status'
import { cn } from '@/lib/shared/utils'
import { latencyLabel } from './monitor-labels'

export type TestNowResponse = NonNullable<ReturnType<typeof useTestStatusMonitorNow>['data']>
type ProbeResult = Extract<TestNowResponse, { ok: true }>['result']

function causeLabel(intl: IntlShape, result: ProbeResult): string {
  switch (result.cause) {
    case 'status_code':
      return result.statusLine ?? String(result.statusCode ?? '')
    case 'timeout':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.timeout',
        defaultMessage: 'Timed out',
      })
    case 'dns':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.dns',
        defaultMessage: 'Host not found',
      })
    case 'connection_refused':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.refused',
        defaultMessage: 'Connection refused',
      })
    case 'connection':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.connection',
        defaultMessage: 'Connection failed',
      })
    case 'tls':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.tls',
        defaultMessage: 'Certificate problem',
      })
    case 'tls_handshake':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.tlsHandshake',
        defaultMessage: 'TLS handshake failed',
      })
    case 'dns_no_records':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.dnsNoRecords',
        defaultMessage: 'No records found',
      })
    case 'dns_server':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.dnsServer',
        defaultMessage: 'DNS server failed',
      })
    case 'dns_mismatch':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.dnsMismatch',
        defaultMessage: 'Answer did not match',
      })
    case 'keyword_missing':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.keywordMissing',
        defaultMessage: 'Keyword not found',
      })
    case 'keyword_present':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.keywordPresent',
        defaultMessage: 'Keyword found',
      })
    case 'blocked_address':
    case 'blocked_port':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.blocked',
        defaultMessage: 'This address cannot be checked',
      })
    case 'bad_redirect':
    case 'redirect_loop':
    case 'too_many_redirects':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.redirect',
        defaultMessage: 'Redirect problem',
      })
    case 'busy':
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.busy',
        defaultMessage: 'Not checked, try again',
      })
    default:
      return intl.formatMessage({
        id: 'admin.status.monitors.cause.invalid',
        defaultMessage: 'The check settings are not valid',
      })
  }
}

/** At most three answers, then how many more. */
function answersLine(answers: readonly string[] | undefined): string | null {
  if (!answers || answers.length === 0) return null
  const shown = answers.slice(0, 3).join(', ')
  return answers.length > 3 ? `${shown} +${answers.length - 3}` : shown
}

/** What an Up check found: the HTTP status line, the DNS answers, or that a port connected. */
function upLine(intl: IntlShape, result: ProbeResult): string | null {
  if (result.statusLine) return result.statusLine
  if (result.answers) return answersLine(result.answers)
  return intl.formatMessage({
    id: 'admin.status.monitors.test.connected',
    defaultMessage: 'Connected',
  })
}

export function TestNowResult({
  response,
  className,
}: {
  response: TestNowResponse | undefined
  className?: string
}) {
  const intl = useIntl()
  if (!response) return null
  if (!response.ok) {
    return (
      <p className={cn('text-xs text-muted-foreground', className)} data-test-now-result="">
        {response.code === 'RATE_LIMITED'
          ? intl.formatMessage(
              {
                id: 'admin.status.monitors.test.rateLimited',
                defaultMessage: 'Too many tests. Try again in {seconds} s.',
              },
              { seconds: response.retryAfterSeconds }
            )
          : intl.formatMessage({
              id: 'admin.status.monitors.test.notAvailable',
              defaultMessage: 'Test now needs a plan with checked monitors.',
            })}
      </p>
    )
  }
  const r = response.result
  const up = r.outcome === 'up'
  const parts = [
    up ? upLine(intl, r) : causeLabel(intl, r),
    !up && r.cause === 'dns_mismatch' ? answersLine(r.answers) : null,
    latencyLabel(intl, r.latencyMs),
    r.certDaysLeft !== null
      ? intl.formatMessage(
          {
            id: 'admin.status.monitors.test.cert',
            defaultMessage: 'certificate valid {days, plural, one {# day} other {# days}}',
          },
          { days: r.certDaysLeft }
        )
      : null,
  ].filter(Boolean)
  return (
    <p
      className={cn('flex flex-wrap items-center gap-2 text-xs', className)}
      data-test-now-result=""
    >
      <span
        className={cn(
          'rounded-full px-2 py-0.5 font-medium',
          up
            ? 'bg-success/15 text-success'
            : r.outcome === 'down'
              ? 'bg-destructive/15 text-destructive'
              : 'bg-muted text-muted-foreground'
        )}
      >
        {up
          ? intl.formatMessage({ id: 'admin.status.monitors.state.up', defaultMessage: 'Up' })
          : r.outcome === 'down'
            ? intl.formatMessage({ id: 'admin.status.monitors.state.down', defaultMessage: 'Down' })
            : intl.formatMessage({
                id: 'admin.status.monitors.test.notChecked',
                defaultMessage: 'Not checked',
              })}
      </span>
      <span className="text-muted-foreground">{parts.join(' · ')}</span>
    </p>
  )
}
