// @vitest-environment node
/**
 * Hostile-target suite for the Port (TCP) probe, mirroring the HTTP suite
 * (`probe-client.hostile.test.ts`).
 *
 * Every case talks to a real local server. Loopback is always refused by the
 * probe, so the tests inject a resolver that answers with documentation
 * addresses (203.0.113.0/24 stands in for "public") or private ones, and a
 * dialer that carries a checked address to the local server's port. The
 * dialer only ever sees addresses the probe already checked, which is what
 * the "never dialled" assertions rely on.
 *
 * The whole suite runs twice: with the private-range allowlist off (set but
 * empty) and on (unset, so the RFC 1918 + ULA default applies).
 */
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net'
import { createServer as createTlsServer } from 'node:tls'
import { X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import type { ProbeDeps } from '../probe-client'
import { ProbeLimiter } from '../probe-limiter'
import { probePort, type PortProbeRequest } from '../probe-port'
import { probeRootCause } from '../../prober/prober-check'

const PUBLIC_A = '203.0.113.10'
const PRIVATE_V4 = '192.168.254.77'
const PRIVATE_V6 = 'fd12:3456::77'

const servers: Server[] = []

async function listen(server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

interface TcpTarget {
  port: number
  connections: number
  /** Bytes the probe sent, over every connection. */
  received: number
}

async function tcpServer(onSocket?: (socket: import('node:net').Socket) => void) {
  const target: TcpTarget = { port: 0, connections: 0, received: 0 }
  const server = createTcpServer((socket) => {
    target.connections++
    socket.on('data', (chunk) => (target.received += chunk.length))
    socket.on('error', () => {})
    onSocket?.(socket)
  })
  target.port = await listen(server)
  return target
}

/** A refused-connection port: bound then closed. */
async function deadPort(): Promise<number> {
  const server = createTcpServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as AddressInfo).port
  await new Promise<void>((resolve) => server.close(() => resolve()))
  return port
}

type DnsTable = Record<string, string[] | ((call: number) => string[])>

function makeDeps(dns: DnsTable, routes: Record<string, number>, extra: Partial<ProbeDeps> = {}) {
  const calls: Record<string, number> = {}
  const resolve = vi.fn(async (host: string) => {
    calls[host] = (calls[host] ?? 0) + 1
    const entry = dns[host]
    if (!entry)
      throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
    const addrs = typeof entry === 'function' ? entry(calls[host]) : entry
    return addrs.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))
  })
  const connectTo = vi.fn((address: string, port: number) => {
    const routed = routes[address]
    if (routed === undefined) throw new Error(`test dialer has no route for ${address}:${port}`)
    return { host: '127.0.0.1', port: routed }
  })
  const deps: ProbeDeps = {
    resolve,
    connectTo,
    ownAddresses: new Set<string>(),
    limiter: new ProbeLimiter({ perProcess: 100, perHost: 100, perAddress: 100 }),
    ...extra,
  }
  return { deps, resolve, connectTo }
}

/** The service port a request names; the dialer carries it to the local server. */
const SERVICE_PORT = 5432

const req = (host: string, extra: Partial<PortProbeRequest> = {}): PortProbeRequest => ({
  host,
  port: SERVICE_PORT,
  timeoutMs: 3000,
  ...extra,
})

afterAll(async () => {
  for (const server of servers) server.close()
})

describe.each([
  ['allowlist off', ''],
  ['allowlist on', undefined],
])('port probe against hostile targets (%s)', (_label, envValue) => {
  const allowlistOn = envValue === undefined
  const saved = process.env.QUACKBACK_MONITOR_PRIVATE_CIDRS
  const savedTenancy = process.env.QUACKBACK_TENANCY

  beforeEach(() => {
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

  describe('a healthy public target', () => {
    it('is up, pinned to the checked address, and sends nothing', async () => {
      const target = await tcpServer()
      const { deps, connectTo, resolve } = makeDeps(
        { 'db.example.com': [PUBLIC_A] },
        { [PUBLIC_A]: target.port }
      )
      const result = await probePort(req('db.example.com'), deps)
      expect(result.outcome).toBe('up')
      expect(result.cause).toBeNull()
      expect(result.statusCode).toBeNull()
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(connectTo).toHaveBeenCalledWith(PUBLIC_A, SERVICE_PORT)
      expect(result.timings.connectMs).not.toBeNull()
      expect(result.sample).toMatchObject({ method: 'TCP', url: `db.example.com:${SERVICE_PORT}` })
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(target.connections).toBe(1)
      expect(target.received).toBe(0)
    })
  })

  describe('private and reserved addresses', () => {
    it('handles a private IPv4 literal by the allowlist', async () => {
      const target = await tcpServer()
      const { deps, connectTo, resolve } = makeDeps({}, { [PRIVATE_V4]: target.port })
      const result = await probePort(req(PRIVATE_V4), deps)
      expect(resolve).not.toHaveBeenCalled()
      if (allowlistOn) {
        expect(result.outcome).toBe('up')
      } else {
        expect(result.cause).toBe('blocked_address')
        expect(connectTo).not.toHaveBeenCalled()
      }
    })

    it('handles a host name that resolves to a private address by the allowlist', async () => {
      const target = await tcpServer()
      const { deps, connectTo } = makeDeps(
        { 'intranet.example.com': [PRIVATE_V4] },
        { [PRIVATE_V4]: target.port }
      )
      const result = await probePort(req('intranet.example.com'), deps)
      if (allowlistOn) {
        expect(result.outcome).toBe('up')
      } else {
        expect(result.cause).toBe('blocked_address')
        expect(connectTo).not.toHaveBeenCalled()
      }
    })

    it('handles private IPv6 and IPv4-mapped literals by the allowlist', async () => {
      const target = await tcpServer()
      for (const host of [PRIVATE_V6, `[${PRIVATE_V6}]`, `::ffff:${PRIVATE_V4}`]) {
        const { deps, connectTo } = makeDeps(
          {},
          { [PRIVATE_V6]: target.port, [PRIVATE_V4]: target.port }
        )
        const result = await probePort(req(host), deps)
        if (allowlistOn) {
          expect(result.outcome, host).toBe('up')
        } else {
          expect(result.cause, host).toBe('blocked_address')
          expect(connectTo).not.toHaveBeenCalled()
        }
      }
    })

    it('refuses a name when any one of its addresses is private', async () => {
      const target = await tcpServer()
      const { deps, connectTo } = makeDeps(
        { 'mixed.example.com': [PUBLIC_A, '169.254.169.254'] },
        { [PUBLIC_A]: target.port }
      )
      const result = await probePort(req('mixed.example.com'), deps)
      expect(result.cause).toBe('blocked_address')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it.each([
      '127.0.0.1',
      '127.1.2.3',
      '0.0.0.0',
      '::1',
      '[::1]',
      '::',
      '::ffff:127.0.0.1',
      '169.254.169.254',
      '168.63.129.16',
      'fd00:ec2::254',
      'fe80::1',
      '64:ff9b::7f00:1',
      '2002:7f00:1::',
      '224.0.0.1',
    ])('always refuses %s', async (host) => {
      const { deps, connectTo } = makeDeps({}, {})
      const result = await probePort(req(host), deps)
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('blocked_address')
      expect(probeRootCause(result)).toBe('This address cannot be checked')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it.each([
      ['localhost', ['127.0.0.1']],
      ['metadata.example.com', ['169.254.169.254']],
      ['v6-metadata.example.com', ['fd00:ec2::254']],
      ['mapped.example.com', ['::ffff:127.0.0.1']],
    ])('always refuses %s resolving to %j', async (host, addrs) => {
      const { deps, connectTo } = makeDeps({ [host]: addrs }, {})
      const result = await probePort(req(host), deps)
      expect(result.cause).toBe('blocked_address')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it("always refuses this instance's own addresses", async () => {
      const target = await tcpServer()
      const { deps, connectTo } = makeDeps(
        { 'self.example.com': [PRIVATE_V4] },
        { [PRIVATE_V4]: target.port },
        { ownAddresses: new Set([PRIVATE_V4]) }
      )
      const result = await probePort(req('self.example.com'), deps)
      expect(result.cause).toBe('blocked_address')
      expect(connectTo).not.toHaveBeenCalled()
    })
  })

  describe('DNS rebinding', () => {
    it('resolves once and connects to the address it checked', async () => {
      const target = await tcpServer()
      const { deps, resolve, connectTo } = makeDeps(
        { 'rebind.example.com': (call) => (call === 1 ? [PUBLIC_A] : ['127.0.0.1']) },
        { [PUBLIC_A]: target.port }
      )
      const result = await probePort(req('rebind.example.com'), deps)
      expect(result.outcome).toBe('up')
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(connectTo).toHaveBeenCalledTimes(1)
      expect(connectTo).toHaveBeenCalledWith(PUBLIC_A, SERVICE_PORT)
    })
  })

  describe('ports and hosts', () => {
    it.each([22, 25, 465, 587, 993, 995, 6667])(
      'checks port %s, which the browser bad-port list would refuse',
      async (port) => {
        const { deps, connectTo } = makeDeps({ 'db.example.com': [PUBLIC_A] }, {})
        await probePort(req('db.example.com', { port }), deps)
        expect(connectTo).toHaveBeenCalledWith(PUBLIC_A, port)
      }
    )

    it.each([0, 65_536, -1, 1.5])('refuses port %s before resolving or dialling', async (port) => {
      const { deps, resolve, connectTo } = makeDeps({ 'db.example.com': [PUBLIC_A] }, {})
      const result = await probePort(req('db.example.com', { port }), deps)
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('blocked_port')
      expect(resolve).not.toHaveBeenCalled()
      expect(connectTo).not.toHaveBeenCalled()
    })

    it.each(['http://db.example.com', 'db example.com', 'db.example.com:5432', 'a..b', ''])(
      'refuses the host %j as not valid',
      async (host) => {
        const { deps, resolve } = makeDeps({}, {})
        const result = await probePort(req(host), deps)
        expect(result.cause).toBe('invalid_request')
        expect(resolve).not.toHaveBeenCalled()
      }
    )
  })

  describe('failures', () => {
    it('reports a refused connection in words', async () => {
      const port = await deadPort()
      const { deps } = makeDeps({ 'db.example.com': [PUBLIC_A] }, { [PUBLIC_A]: port })
      const result = await probePort(req('db.example.com'), deps)
      expect(result.cause).toBe('connection_refused')
      expect(probeRootCause(result)).toBe('Connection refused')
    })

    it('reports a name that does not resolve', async () => {
      const { deps } = makeDeps({}, {})
      const result = await probePort(req('nowhere.example.com'), deps)
      expect(result.cause).toBe('dns')
      expect(probeRootCause(result)).toBe('Host not found')
    })

    it('counts DNS inside the deadline', async () => {
      const { deps, connectTo } = makeDeps({}, {})
      deps.resolve = () => new Promise(() => {})
      const started = Date.now()
      const result = await probePort(req('slow-dns.example.com', { timeoutMs: 200 }), deps)
      expect(result.cause).toBe('timeout')
      expect(result.detail).toBe('dns')
      expect(probeRootCause(result)).toBe('Timed out')
      expect(connectTo).not.toHaveBeenCalled()
      expect(Date.now() - started).toBeLessThan(2000)
    })
  })

  describe('concurrency caps', () => {
    it('holds a probe while the host is at its cap and gives up without blaming the target', async () => {
      const target = await tcpServer()
      const limiter = new ProbeLimiter({ perProcess: 100, perHost: 1, perAddress: 1 })
      const { deps } = makeDeps({}, { [PUBLIC_A]: target.port }, { limiter })
      // The first probe holds the host slot on a lookup that answers late.
      deps.resolve = vi.fn(
        () =>
          new Promise<Array<{ address: string; family: number }>>((resolve) =>
            setTimeout(() => resolve([{ address: PUBLIC_A, family: 4 }]), 300)
          )
      )
      const first = probePort(req('db.example.com', { timeoutMs: 2000 }), deps)
      const second = await probePort(req('db.example.com', { timeoutMs: 100 }), deps)
      expect(second.outcome).toBe('not_checked')
      expect(second.cause).toBe('busy')
      expect((await first).outcome).toBe('up')
    })

    it('takes the process slot only to connect, so a slow lookup never holds one', async () => {
      const target = await tcpServer()
      const limiter = new ProbeLimiter({ perProcess: 1, perHost: 1, perAddress: 1 })
      const { deps } = makeDeps({}, { [PUBLIC_A]: target.port }, { limiter })
      deps.resolve = vi.fn(
        (host: string) =>
          new Promise<Array<{ address: string; family: number }>>((resolve) =>
            setTimeout(
              () => resolve([{ address: PUBLIC_A, family: 4 }]),
              host === 'slow.example.com' ? 300 : 0
            )
          )
      )
      const first = probePort(req('slow.example.com', { timeoutMs: 2000 }), deps)
      const other = await probePort(req('db.example.com', { timeoutMs: 100 }), deps)
      expect(other.outcome).toBe('up')
      expect((await first).outcome).toBe('up')
      expect(limiter.inFlight('process', '')).toBe(0)
    })
  })
})

describe('port probe over TLS', () => {
  let dir: string
  let cert: Buffer
  let key: Buffer
  let otherCert: Buffer
  let otherKey: Buffer

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'probe-port-tls-'))
    const make = (name: string, cn: string) => {
      execFileSync(
        'openssl',
        [
          'req',
          '-x509',
          '-newkey',
          'rsa:2048',
          '-nodes',
          '-keyout',
          join(dir, `${name}.key`),
          '-out',
          join(dir, `${name}.crt`),
          '-days',
          '30',
          '-subj',
          `/CN=${cn}`,
          '-addext',
          `subjectAltName=DNS:${cn}`,
        ],
        { stdio: 'ignore' }
      )
      return [readFileSync(join(dir, `${name}.crt`)), readFileSync(join(dir, `${name}.key`))]
    }
    ;[cert, key] = make('acme', 'mail.example.com')
    ;[otherCert, otherKey] = make('other', 'other.example.com')
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  async function tlsServer(serverCert: Buffer, serverKey: Buffer) {
    const server = createTlsServer({ cert: serverCert, key: serverKey }, (socket) => {
      socket.on('error', () => {})
    })
    server.on('tlsClientError', () => {})
    return listen(server)
  }

  const tlsReq = (extra: Partial<PortProbeRequest> = {}) =>
    req('mail.example.com', { port: 8443, tls: true, ...extra })

  it('reads the certificate and the days until it expires', async () => {
    const port = await tlsServer(cert, key)
    const validTo = new Date(new X509Certificate(cert).validTo).getTime()
    const { deps } = makeDeps(
      { 'mail.example.com': [PUBLIC_A] },
      { [PUBLIC_A]: port },
      { ca: cert, now: () => validTo - 10.5 * 86_400_000 }
    )
    const result = await probePort(tlsReq(), deps)
    expect(result.outcome).toBe('up')
    expect(result.certDaysLeft).toBe(10)
    expect(result.certExpiresAt).toBe(validTo)
    expect(result.timings.tlsMs).not.toBeNull()
    expect(result.sample.method).toBe('TLS')
  })

  it('fails an untrusted certificate as a failed handshake', async () => {
    const port = await tlsServer(cert, key)
    const { deps } = makeDeps({ 'mail.example.com': [PUBLIC_A] }, { [PUBLIC_A]: port })
    const result = await probePort(tlsReq(), deps)
    expect(result.outcome).toBe('down')
    expect(result.cause).toBe('tls_handshake')
    expect(probeRootCause(result)).toBe('TLS handshake failed')
  })

  it('checks the certificate against the host name, not the pinned address', async () => {
    const port = await tlsServer(otherCert, otherKey)
    const { deps } = makeDeps(
      { 'mail.example.com': [PUBLIC_A] },
      { [PUBLIC_A]: port },
      { ca: otherCert }
    )
    const result = await probePort(tlsReq(), deps)
    expect(result.cause).toBe('tls_handshake')
  })

  it('fails a server that does not speak TLS', async () => {
    const target = await tcpServer((socket) => socket.end('220 smtp ready\r\n'))
    const { deps } = makeDeps({ 'mail.example.com': [PUBLIC_A] }, { [PUBLIC_A]: target.port })
    const result = await probePort(tlsReq(), deps)
    expect(result.outcome).toBe('down')
    expect(result.cause).toBe('tls_handshake')
  })

  it('times out a server that never answers the handshake, inside one deadline', async () => {
    const target = await tcpServer()
    const { deps } = makeDeps({ 'mail.example.com': [PUBLIC_A] }, { [PUBLIC_A]: target.port })
    const started = Date.now()
    const result = await probePort(tlsReq({ timeoutMs: 300 }), deps)
    expect(result.cause).toBe('timeout')
    expect(result.detail).toBe('tls')
    expect(Date.now() - started).toBeLessThan(2000)
  })
})
