// @vitest-environment node
/**
 * The DNS probe against a scripted DNS server on loopback (`dns-stub.ts`).
 *
 * The probe never asks a loopback resolver, so the tests name a public
 * documentation address (203.0.113.53) or a private one as the resolver and
 * route the checked address to the stub (`resolverServer`), the way the
 * other suites carry a checked address to a local server.
 *
 * The address rules run twice: with the private-range allowlist off (set but
 * empty) and on (unset, so the RFC 1918 + ULA default applies).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import type { ProbeDeps } from '../probe-client'
import { answerMatches, probeDns, type DnsProbeRequest } from '../probe-dns'
import { ProbeLimiter } from '../probe-limiter'
import { probeRootCause } from '../../prober/prober-check'
import { DnsStub } from './dns-stub'

const RESOLVER = '203.0.113.53'
const PRIVATE_RESOLVER = '192.168.254.53'

const stub = new DnsStub()

beforeAll(async () => {
  await stub.start()
})
afterAll(async () => {
  await stub.stop()
})

function deps(extra: Partial<ProbeDeps> = {}): ProbeDeps & { routed: string[] } {
  const routed: string[] = []
  return {
    routed,
    ownAddresses: new Set<string>(),
    limiter: new ProbeLimiter({ perProcess: 100, perHost: 100, perAddress: 100 }),
    resolverServer: (address) => {
      routed.push(address)
      return `127.0.0.1:${stub.port}`
    },
    ...extra,
  }
}

const ask = (host: string, extra: Partial<DnsProbeRequest> = {}): DnsProbeRequest => ({
  host,
  recordType: 'A',
  resolver: RESOLVER,
  timeoutMs: 2000,
  ...extra,
})

describe.each([
  ['allowlist off', ''],
  ['allowlist on', undefined],
])('DNS probe (%s)', (_label, envValue) => {
  const allowlistOn = envValue === undefined
  const saved = process.env.QUACKBACK_MONITOR_PRIVATE_CIDRS
  const savedTenancy = process.env.QUACKBACK_TENANCY

  beforeEach(() => {
    stub.clear()
    delete process.env.QUACKBACK_TENANCY
    if (envValue === undefined) delete process.env.QUACKBACK_MONITOR_PRIVATE_CIDRS
    else process.env.QUACKBACK_MONITOR_PRIVATE_CIDRS = envValue
  })
  afterEach(() => {
    if (saved === undefined) delete process.env.QUACKBACK_MONITOR_PRIVATE_CIDRS
    else process.env.QUACKBACK_MONITOR_PRIVATE_CIDRS = saved
    if (savedTenancy === undefined) delete process.env.QUACKBACK_TENANCY
    else process.env.QUACKBACK_TENANCY = savedTenancy
  })

  describe('answers', () => {
    beforeEach(() => {
      stub.set('acme.example.com', {
        records: {
          A: ['93.184.216.34', '93.184.216.35'],
          AAAA: ['2606:2800:220:1:248:1893:25C8:1946'],
          CNAME: ['Edge.Example.NET.'],
          NS: ['ns1.example.com'],
          MX: [
            { priority: 10, exchange: 'mail.example.com' },
            { priority: 20, exchange: 'backup.example.com' },
          ],
          TXT: [['v=spf1 include:_spf.example.com', ' -all']],
        },
      })
    })

    it('is up when the name resolves, asking the named resolver', async () => {
      const d = deps()
      const result = await probeDns(ask('acme.example.com'), d)
      expect(result.outcome).toBe('up')
      expect(result.cause).toBeNull()
      expect(result.answers).toEqual(['93.184.216.34', '93.184.216.35'])
      expect(result.timings.dnsMs).not.toBeNull()
      expect(d.routed).toEqual([RESOLVER])
      expect(stub.queries).toEqual([{ name: 'acme.example.com', type: 'A' }])
      expect(result.sample).toMatchObject({
        method: 'DNS',
        url: `A acme.example.com @${RESOLVER}`,
        bodyExcerpt: '93.184.216.34\n93.184.216.35',
      })
    })

    it.each([
      ['AAAA', ['2606:2800:220:1:248:1893:25c8:1946']],
      ['CNAME', ['edge.example.net']],
      ['NS', ['ns1.example.com']],
      ['MX', ['10 mail.example.com', '20 backup.example.com']],
    ] as const)('reads %s records as text', async (recordType, answers) => {
      const result = await probeDns(ask('acme.example.com', { recordType }), deps())
      expect(result.outcome).toBe('up')
      expect(result.answers).toEqual(answers)
    })

    it("joins a TXT record's strings", async () => {
      const result = await probeDns(ask('acme.example.com', { recordType: 'TXT' }), deps())
      expect(result.outcome).toBe('up')
      expect(result.answers).toEqual(['v=spf1 include:_spf.example.com -all'])
    })

    it('passes when an answer equals or contains the expected value', async () => {
      const cases: Array<[DnsProbeRequest['recordType'], 'equals' | 'contains', string]> = [
        ['A', 'equals', '93.184.216.35'],
        ['A', 'contains', '93.184.216'],
        ['CNAME', 'equals', 'EDGE.example.net.'],
        ['MX', 'equals', '10 mail.example.com'],
        ['MX', 'contains', 'backup.example.com'],
        ['AAAA', 'equals', '2606:2800:220:1:248:1893:25c8:1946'],
        ['TXT', 'contains', 'include:_spf.example.com'],
      ]
      for (const [recordType, mode, value] of cases) {
        const result = await probeDns(
          ask('acme.example.com', { recordType, expectedAnswer: { mode, value } }),
          deps()
        )
        expect(result.outcome, `${recordType} ${mode} ${value}`).toBe('up')
      }
    })

    it('is down in words when no answer matches, and shows the answers', async () => {
      const result = await probeDns(
        ask('acme.example.com', { expectedAnswer: { mode: 'equals', value: '93.184.216' } }),
        deps()
      )
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('dns_mismatch')
      expect(probeRootCause(result)).toBe('Answer did not match')
      expect(result.answers).toEqual(['93.184.216.34', '93.184.216.35'])
    })
  })

  describe('failures', () => {
    it('says a name that does not exist has no records', async () => {
      const result = await probeDns(ask('nowhere.example.com'), deps())
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('dns_no_records')
      expect(probeRootCause(result)).toBe('No records found')
    })

    it('says a name with no records of the type has none', async () => {
      stub.set('bare.example.com', { records: { A: ['93.184.216.34'] } })
      const result = await probeDns(ask('bare.example.com', { recordType: 'MX' }), deps())
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('dns_no_records')
      expect(probeRootCause(result)).toBe('No records found')
    })

    it.each(['servfail', 'refused'] as const)('says the server failed on %s', async (rcode) => {
      stub.set('broken.example.com', { rcode })
      const result = await probeDns(ask('broken.example.com'), deps())
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('dns_server')
      expect(probeRootCause(result)).toBe('DNS server failed')
    })

    it('times out a resolver that never answers, inside one deadline', async () => {
      stub.set('silent.example.com', { drop: true })
      const started = Date.now()
      const result = await probeDns(ask('silent.example.com', { timeoutMs: 300 }), deps())
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('timeout')
      expect(probeRootCause(result)).toBe('Timed out')
      expect(Date.now() - started).toBeLessThan(2000)
    })
  })

  describe('the resolver is an outbound target', () => {
    it('handles a private resolver by the allowlist', async () => {
      stub.set('acme.example.com', { records: { A: ['93.184.216.34'] } })
      const d = deps()
      const result = await probeDns(ask('acme.example.com', { resolver: PRIVATE_RESOLVER }), d)
      if (allowlistOn) {
        expect(result.outcome).toBe('up')
      } else {
        expect(result.cause).toBe('blocked_address')
        expect(d.routed).toEqual([])
        expect(stub.queries).toEqual([])
      }
    })

    it.each(['127.0.0.1', '::1', '169.254.169.254', 'fd00:ec2::254', '0.0.0.0', '224.0.0.1'])(
      'always refuses the resolver %s and never asks it',
      async (resolver) => {
        const d = deps()
        const result = await probeDns(ask('acme.example.com', { resolver }), d)
        expect(result.cause).toBe('blocked_address')
        expect(probeRootCause(result)).toBe('This address cannot be checked')
        expect(d.routed).toEqual([])
        expect(stub.queries).toEqual([])
      }
    )

    it('refuses a resolver that is a host name, not an address', async () => {
      const d = deps()
      const result = await probeDns(ask('acme.example.com', { resolver: 'dns.example.com' }), d)
      expect(result.cause).toBe('invalid_request')
      expect(d.routed).toEqual([])
    })
  })

  describe('answers that point inside a network', () => {
    it('handles a name resolving to a private address by the allowlist, showing nothing', async () => {
      stub.set('intranet.example.com', { records: { A: ['192.168.254.77'] } })
      const result = await probeDns(ask('intranet.example.com'), deps())
      if (allowlistOn) {
        expect(result.outcome).toBe('up')
      } else {
        expect(result.cause).toBe('blocked_address')
        expect(result.answers).toEqual([])
        expect(result.sample.bodyExcerpt).toBe('')
      }
    })

    it.each([
      ['A', ['93.184.216.34', '127.0.0.1']],
      ['A', ['169.254.169.254']],
      ['AAAA', ['::1']],
      ['AAAA', ['fe80::1']],
    ] as const)('always refuses %s answers %j', async (recordType, values) => {
      stub.set('sneaky.example.com', { records: { [recordType]: values } })
      const result = await probeDns(ask('sneaky.example.com', { recordType }), deps())
      expect(result.cause).toBe('blocked_address')
      expect(result.answers).toEqual([])
    })
  })

  describe('names', () => {
    it.each([
      'localhost',
      'db.localhost',
      'postgres.service.internal',
      'printer.local',
      '1.0.0.127.in-addr.arpa',
    ])('refuses %s with the system resolver, before any lookup', async (host) => {
      const started = Date.now()
      const result = await probeDns(ask(host, { resolver: null }), deps())
      expect(result.cause).toBe('blocked_address')
      expect(Date.now() - started).toBeLessThan(500)
    })

    it('asks a named resolver for an internal name, but never for localhost', async () => {
      stub.set('db.internal', { records: { A: ['93.184.216.34'] } })
      expect((await probeDns(ask('db.internal'), deps())).outcome).toBe('up')
      const local = await probeDns(ask('localhost'), deps())
      expect(local.cause).toBe('blocked_address')
      expect(stub.queries.map((q) => q.name)).toEqual(['db.internal'])
    })

    describe('in pooled mode', () => {
      beforeEach(() => {
        process.env.QUACKBACK_TENANCY = 'pooled'
      })

      it.each(['db', 'redis', 'db.lan', 'nas.home', 'repo.corp', 'api.test', 'x.invalid', 'a.b.1'])(
        'refuses %s with the system resolver, before any lookup',
        async (host) => {
          const started = Date.now()
          const result = await probeDns(ask(host, { resolver: null }), deps())
          expect(result.cause).toBe('blocked_address')
          expect(result.detail).toBe('internal_name')
          expect(Date.now() - started).toBeLessThan(500)
        }
      )

      it('reads a name with private answers like a name that does not exist', async () => {
        stub.set('intranet.example.com', { records: { A: ['192.168.254.77'] } })
        const hidden = await probeDns(ask('intranet.example.com'), deps())
        const missing = await probeDns(ask('missing.example.com'), deps())
        expect(missing.cause).toBe('dns_no_records')
        expect(missing.detail).toBeNull()
        expect({ cause: hidden.cause, detail: hidden.detail, answers: hidden.answers }).toEqual({
          cause: missing.cause,
          detail: missing.detail,
          answers: missing.answers,
        })
        expect(hidden.sample.bodyExcerpt).toBe('')
      })
    })

    it.each(['http://acme.example.com', 'acme example.com', '93.184.216.34', 'a..b', ''])(
      'refuses the name %j as not valid',
      async (host) => {
        const result = await probeDns(ask(host), deps())
        expect(result.cause).toBe('invalid_request')
        expect(stub.queries).toEqual([])
      }
    )
  })

  describe('concurrency caps', () => {
    it('holds a probe while the resolver is at its cap and gives up without blaming it', async () => {
      stub.set('slow.example.com', { drop: true })
      const limiter = new ProbeLimiter({ perProcess: 100, perHost: 1, perAddress: 1 })
      const first = probeDns(ask('slow.example.com', { timeoutMs: 400 }), deps({ limiter }))
      const second = await probeDns(ask('acme.example.com', { timeoutMs: 100 }), deps({ limiter }))
      expect(second.outcome).toBe('not_checked')
      expect(second.cause).toBe('busy')
      expect((await first).cause).toBe('timeout')
    })

    it('a probe queued behind a busy resolver leaves the process slot to other names', async () => {
      stub.set('slow.example.com', { drop: true })
      stub.set('acme.example.com', { records: { A: ['93.184.216.34'] } })
      const limiter = new ProbeLimiter({ perProcess: 2, perHost: 1, perAddress: 1 })
      const first = probeDns(ask('slow.example.com', { timeoutMs: 400 }), deps({ limiter }))
      const queued = probeDns(ask('slow.example.com', { timeoutMs: 600 }), deps({ limiter }))
      await new Promise((resolve) => setTimeout(resolve, 20))
      const other = await probeDns(
        ask('acme.example.com', { timeoutMs: 150, resolver: '198.51.100.53' }),
        deps({ limiter })
      )
      expect(other.outcome).toBe('up')
      expect((await first).cause).toBe('timeout')
      await queued
      expect(limiter.inFlight('process', '')).toBe(0)
    })
  })
})

describe('answerMatches', () => {
  it('compares names without case or trailing dot, and TXT exactly', () => {
    expect(
      answerMatches(['mail.example.com'], 'CNAME', { mode: 'equals', value: 'MAIL.example.com.' })
    ).toBe(true)
    expect(answerMatches(['Hello'], 'TXT', { mode: 'equals', value: 'hello' })).toBe(false)
    expect(
      answerMatches(['::ffff:93.184.216.34'], 'AAAA', { mode: 'equals', value: '93.184.216.34' })
    ).toBe(true)
  })
})
