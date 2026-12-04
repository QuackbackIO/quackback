/**
 * One monitor check as the runtime runs it, and the verdict a flip writes.
 *
 * - `runCheck`: the probe with its retries (`probeWithRetries`). It counts
 *   for nothing when the client could not run it (`not_checked`), when the
 *   caller stopped wanting it, or when it overlapped an event loop stall: a
 *   stalled loop makes a healthy target look slow or timed out.
 * - `flipVerdict`: what `recordSourceVerdict` is sent for a flip.
 * - `checkRecord`: what the flush buffer counts for a check.
 */
import type { StatusComponentId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import type { ProbeResult } from '../monitor/probe-client'
import type { ProberVerdict } from './prober-backend'
import type { CheckRecord } from './prober-rollups'
import type { LagGuard, ProberClock } from './prober-lag'
import { probeWithRetries } from './prober-thresholds'
import { ROOT_CAUSE_MESSAGES } from '@/lib/shared/status-root-cause'

const log = logger.child({ component: 'status-prober' })

/** A check that counts: its result and when it started. */
export interface Probed {
  result: ProbeResult
  startedMono: number
  startedAt: number
}

export async function runCheck(input: {
  componentId: StatusComponentId
  attempt: () => Promise<ProbeResult>
  wanted: () => boolean
  clock: ProberClock
  lag: LagGuard
}): Promise<Probed | null> {
  const startedMono = input.clock.monotonic()
  const startedAt = input.clock.now()
  const result = await probeWithRetries(input.attempt, input.wanted)
  if (!result || result.outcome === 'not_checked' || !input.wanted()) return null
  if (input.lag.stalledSince(startedMono)) {
    log.warn(
      { componentId: input.componentId },
      'check discarded: the event loop stalled while it ran'
    )
    return null
  }
  return { result, startedMono, startedAt }
}

export function flipVerdict(input: {
  componentId: StatusComponentId
  sourceId: string
  verdict: 'up' | 'down'
  epoch: number
  configRevision: number
  observedAt: number
  /** When the failing run's first check started (epoch ms). */
  firstFailedAt: number
  result: ProbeResult
}): ProberVerdict {
  const { verdict, result } = input
  const down = verdict === 'down'
  return {
    componentId: input.componentId,
    sourceId: input.sourceId,
    verdict,
    epoch: input.epoch,
    configRevision: input.configRevision,
    observedAt: new Date(input.observedAt),
    firstFailedAt: down ? new Date(input.firstFailedAt) : null,
    rootCause: down ? probeRootCause(result) : null,
    sample: down ? result.sample : null,
    leaseLive: true,
  }
}

export function checkRecord(
  componentId: StatusComponentId,
  { result, startedAt }: Probed
): CheckRecord {
  const failed = result.outcome === 'down'
  return {
    componentId,
    at: startedAt,
    failed,
    latencyMs: result.latencyMs,
    statusCode: result.statusCode,
    rootCause: failed ? probeRootCause(result) : null,
    sample: failed ? result.sample : null,
    certExpiresAt: result.certExpiresAt ?? null,
  }
}

/**
 * A failed check's root cause as the team reads it, in the alert email, the
 * chat alert, the incident page and the monitor page: "HTTP 503", "Timed
 * out", "Keyword not found", "Connection refused", "No records found".
 * Stored as written, like a heartbeat's missed
 * ping, in the words Test now uses for the same cause.
 */
export function probeRootCause(result: ProbeResult): string | null {
  const words = ROOT_CAUSE_MESSAGES
  switch (result.cause) {
    case null:
      return null
    case 'status_code':
      return `HTTP ${result.statusCode ?? result.detail ?? ''}`.trimEnd()
    case 'timeout':
      return words.timeout.defaultMessage
    case 'dns':
      return words.dns.defaultMessage
    case 'connection_refused':
      return words.connectionRefused.defaultMessage
    case 'connection':
      return words.connection.defaultMessage
    case 'tls':
      return result.detail
        ? words.tlsDetail.defaultMessage.replace('{detail}', result.detail)
        : words.tls.defaultMessage
    case 'tls_handshake':
      return words.tlsHandshake.defaultMessage
    case 'dns_no_records':
      return words.dnsNoRecords.defaultMessage
    case 'dns_server':
      return words.dnsServer.defaultMessage
    case 'dns_mismatch':
      return words.dnsMismatch.defaultMessage
    case 'keyword_missing':
      return words.keywordMissing.defaultMessage
    case 'keyword_present':
      return words.keywordPresent.defaultMessage
    case 'blocked_address':
    case 'blocked_port':
      return words.blocked.defaultMessage
    case 'bad_redirect':
    case 'redirect_loop':
    case 'too_many_redirects':
      return words.redirect.defaultMessage
    case 'busy':
      return words.busy.defaultMessage
    case 'invalid_url':
    case 'invalid_request':
      return words.invalid.defaultMessage
  }
}
