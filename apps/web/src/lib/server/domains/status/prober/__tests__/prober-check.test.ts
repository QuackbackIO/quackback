import { describe, expect, it } from 'vitest'
import type { StatusComponentId } from '@quackback/ids'
import type { ProbeCause, ProbeResult } from '../../monitor/probe-client'
import { checkRecord, flipVerdict, probeRootCause } from '../prober-check'

const ID = 'status_component_01kabc' as StatusComponentId

function result(
  cause: ProbeCause | null,
  detail: string | null,
  outcome: ProbeResult['outcome'] = 'down'
): ProbeResult {
  return {
    outcome,
    cause,
    detail,
    statusCode: cause === 'status_code' ? Number(detail) : null,
    statusLine: null,
    latencyMs: 12,
    certDaysLeft: null,
    redirects: 0,
    bodyTruncated: false,
    timings: { dnsMs: null, connectMs: null, tlsMs: null, firstByteMs: null, totalMs: 12 },
    sample: { request: '', response: null } as unknown as ProbeResult['sample'],
  }
}

describe('probeRootCause', () => {
  it('reads as a person would say it, never as a code', () => {
    expect(probeRootCause(result('status_code', '503'))).toBe('HTTP 503')
    expect(probeRootCause(result('timeout', 'connect'))).toBe('Timed out')
    expect(probeRootCause(result('dns', 'ENOTFOUND'))).toBe('Host not found')
    expect(probeRootCause(result('connection_refused', 'ECONNREFUSED'))).toBe('Connection refused')
    expect(probeRootCause(result('connection', 'ECONNRESET'))).toBe('Connection failed')
    expect(probeRootCause(result('tls', 'CERT_HAS_EXPIRED'))).toBe(
      'Certificate problem (CERT_HAS_EXPIRED)'
    )
    // A detail holding a replacement pattern is stored as the check reported it.
    expect(probeRootCause(result('tls', "bad $& and $' cert"))).toBe(
      "Certificate problem (bad $& and $' cert)"
    )
    expect(probeRootCause(result('keyword_missing', null))).toBe('Keyword not found')
    expect(probeRootCause(result('keyword_present', null))).toBe('Keyword found')
    expect(probeRootCause(result('blocked_address', 'private'))).toBe(
      'This address cannot be checked'
    )
    expect(probeRootCause(result('blocked_port', null))).toBe('This address cannot be checked')
    expect(probeRootCause(result('too_many_redirects', null))).toBe('Redirect problem')
    expect(probeRootCause(result('redirect_loop', null))).toBe('Redirect problem')
    expect(probeRootCause(result('bad_redirect', null))).toBe('Redirect problem')
    expect(probeRootCause(result('invalid_url', null))).toBe('The check settings are not valid')
    expect(probeRootCause(result(null, null, 'up'))).toBeNull()
  })

  it('is what a Down verdict and a failed check record carry', () => {
    const failed = result('status_code', '503')
    const verdict = flipVerdict({
      componentId: ID,
      sourceId: 'builtin',
      verdict: 'down',
      epoch: 1,
      configRevision: 1,
      observedAt: 1_000,
      firstFailedAt: 500,
      result: failed,
    })
    expect(verdict.rootCause).toBe('HTTP 503')
    expect(checkRecord(ID, { result: failed, startedMono: 0, startedAt: 1_000 }).rootCause).toBe(
      'HTTP 503'
    )
  })
})
