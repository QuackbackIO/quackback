// @vitest-environment node
/**
 * Hostile-target suite for the uptime probe client.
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
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http'
import { createServer as createHttpsServer } from 'node:https'
import { createServer as createTcpServer, type AddressInfo, type Server } from 'node:net'
import { X509Certificate } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import { probeHttp, type ProbeDeps, type ProbeRequest } from '../probe-client'
import { ProbeLimiter } from '../probe-limiter'

const PUBLIC_A = '203.0.113.10'
const PUBLIC_B = '203.0.113.20'
const PRIVATE_V4 = '192.168.254.77'
const PRIVATE_V6 = 'fd12:3456::77'

interface Recorded {
  method: string
  url: string
  headers: IncomingMessage['headers']
  body: string
}

interface TestServer {
  port: number
  requests: Recorded[]
  close: () => Promise<void>
}

const servers: Server[] = []

async function listen(server: Server): Promise<number> {
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

async function httpServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void
): Promise<TestServer> {
  const requests: Recorded[] = []
  const server = createHttpServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c: Buffer) => chunks.push(c))
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8')
      requests.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body })
      handler(req, res, body)
    })
  })
  const port = await listen(server)
  return {
    port,
    requests,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

const ok =
  (body = 'all good') =>
  (_req: IncomingMessage, res: ServerResponse) => {
    res.writeHead(200, { 'content-type': 'text/plain' })
    res.end(body)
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
    userAgent: 'Mozilla/5.0 (compatible; QuackbackMonitor/1.0; +mailto:abuse@example.com)',
    ...extra,
  }
  return { deps, resolve, connectTo }
}

const get = (url: string, extra: Partial<ProbeRequest> = {}): ProbeRequest => ({
  url,
  timeoutMs: 3000,
  ...extra,
})

afterAll(async () => {
  for (const server of servers) server.close()
})

describe.each([
  ['allowlist off', ''],
  ['allowlist on', undefined],
])('probe client against hostile targets (%s)', (_label, envValue) => {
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
    it('is up, pinned to the checked address, and identifies itself', async () => {
      const server = await httpServer(ok())
      const { deps, connectTo, resolve } = makeDeps(
        { 'acme.example.com': [PUBLIC_A] },
        { [PUBLIC_A]: server.port }
      )
      const result = await probeHttp(get('http://acme.example.com/health'), deps)

      expect(result.outcome).toBe('up')
      expect(result.cause).toBeNull()
      expect(result.statusCode).toBe(200)
      expect(result.statusLine).toBe('HTTP/1.1 200 OK')
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(connectTo).toHaveBeenCalledWith(PUBLIC_A, 80)
      const seen = server.requests[0]
      expect(seen.headers.host).toBe('acme.example.com')
      expect(seen.headers['user-agent']).toBe(deps.userAgent)
      expect(seen.headers['accept-encoding']).toBe('identity')
      expect(result.timings.dnsMs).not.toBeNull()
      expect(result.timings.connectMs).not.toBeNull()
      expect(result.timings.firstByteMs).not.toBeNull()
      expect(result.timings.tlsMs).toBeNull()
      expect(result.latencyMs).toBeGreaterThanOrEqual(0)
      expect(result.sample.statusLine).toBe('HTTP/1.1 200 OK')
      expect(result.sample.bodyExcerpt).toBe('all good')
    })

    it('cannot have its User-Agent, Host or framing headers overridden', async () => {
      const server = await httpServer(ok())
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const result = await probeHttp(
        get('http://acme.example.com/', {
          headers: [
            { name: 'User-Agent', value: 'innocent-browser' },
            { name: 'Host', value: 'internal.example.com' },
            { name: 'Transfer-Encoding', value: 'chunked' },
          ],
        }),
        deps
      )
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('invalid_request')
      expect(server.requests).toHaveLength(0)
    })
  })

  describe('private and reserved addresses', () => {
    it('handles a private IPv4 literal by the allowlist', async () => {
      const server = await httpServer(ok())
      const { deps, connectTo, resolve } = makeDeps({}, { [PRIVATE_V4]: server.port })
      const result = await probeHttp(get(`http://${PRIVATE_V4}/`), deps)
      expect(resolve).not.toHaveBeenCalled()
      if (allowlistOn) {
        expect(result.outcome).toBe('up')
      } else {
        expect(result.cause).toBe('blocked_address')
        expect(connectTo).not.toHaveBeenCalled()
      }
    })

    it('handles a host name that resolves to a private address by the allowlist', async () => {
      const server = await httpServer(ok())
      const { deps, connectTo } = makeDeps(
        { 'intranet.example.com': [PRIVATE_V4] },
        { [PRIVATE_V4]: server.port }
      )
      const result = await probeHttp(get('http://intranet.example.com/'), deps)
      if (allowlistOn) {
        expect(result.outcome).toBe('up')
      } else {
        expect(result.outcome).toBe('down')
        expect(result.cause).toBe('blocked_address')
        expect(connectTo).not.toHaveBeenCalled()
      }
    })

    it('handles private IPv6 and IPv4-mapped literals by the allowlist', async () => {
      const server = await httpServer(ok())
      for (const url of [`http://[${PRIVATE_V6}]/`, `http://[::ffff:${PRIVATE_V4}]/`]) {
        const { deps, connectTo } = makeDeps(
          {},
          {
            [PRIVATE_V6]: server.port,
            [PRIVATE_V4]: server.port,
            [`::ffff:c0a8:fe4d`]: server.port,
          }
        )
        const result = await probeHttp(get(url), deps)
        if (allowlistOn) {
          expect(result.outcome, url).toBe('up')
        } else {
          expect(result.cause, url).toBe('blocked_address')
          expect(connectTo).not.toHaveBeenCalled()
        }
      }
    })

    it('refuses a name when any one of its addresses is private', async () => {
      const server = await httpServer(ok())
      const { deps, connectTo } = makeDeps(
        { 'mixed.example.com': [PUBLIC_A, '169.254.169.254'] },
        { [PUBLIC_A]: server.port }
      )
      const result = await probeHttp(get('http://mixed.example.com/'), deps)
      expect(result.cause).toBe('blocked_address')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it.each([
      'http://127.0.0.1/',
      'http://127.1.2.3:8080/',
      'http://2130706433/',
      'http://0x7f.1/',
      'http://0.0.0.0/',
      'http://[::1]/',
      'http://[::]/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://[::ffff:169.254.169.254]/',
      'http://168.63.129.16/',
      'http://[fd00:ec2::254]/',
      'http://[fe80::1]/',
      'http://[64:ff9b::7f00:1]/',
      'http://[2002:7f00:1::]/',
      'http://224.0.0.1/',
    ])('always refuses %s', async (url) => {
      const { deps, connectTo } = makeDeps({}, {})
      const result = await probeHttp(get(url), deps)
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('blocked_address')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it.each([
      ['localhost', ['127.0.0.1']],
      ['metadata.example.com', ['169.254.169.254']],
      ['v6-metadata.example.com', ['fd00:ec2::254']],
      ['link-local.example.com', ['fe80::1']],
      ['mapped.example.com', ['::ffff:127.0.0.1']],
    ])('always refuses %s resolving to %j', async (host, addrs) => {
      const { deps, connectTo } = makeDeps({ [host]: addrs }, {})
      const result = await probeHttp(get(`http://${host}/`), deps)
      expect(result.cause).toBe('blocked_address')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it("always refuses this instance's own addresses", async () => {
      const server = await httpServer(ok())
      const { deps, connectTo } = makeDeps(
        { 'self.example.com': [PRIVATE_V4] },
        { [PRIVATE_V4]: server.port },
        { ownAddresses: new Set([PRIVATE_V4]) }
      )
      const result = await probeHttp(get('http://self.example.com/'), deps)
      expect(result.cause).toBe('blocked_address')
      expect(connectTo).not.toHaveBeenCalled()
    })
  })

  describe('DNS rebinding', () => {
    const rebinding: DnsTable = {
      'rebind.example.com': (call) => (call === 1 ? [PUBLIC_A] : ['127.0.0.1']),
    }

    it('resolves once per hop and connects to the address it checked', async () => {
      const server = await httpServer(ok())
      const { deps, resolve, connectTo } = makeDeps(rebinding, { [PUBLIC_A]: server.port })
      const result = await probeHttp(get('http://rebind.example.com/'), deps)
      expect(result.outcome).toBe('up')
      expect(resolve).toHaveBeenCalledTimes(1)
      expect(connectTo).toHaveBeenCalledTimes(1)
      expect(connectTo).toHaveBeenCalledWith(PUBLIC_A, 80)
    })

    it('re-checks the address on a redirect back to the same host', async () => {
      const server = await httpServer((req, res) => {
        res.writeHead(302, { location: '/second' })
        res.end()
      })
      const { deps, connectTo } = makeDeps(rebinding, { [PUBLIC_A]: server.port })
      const result = await probeHttp(get('http://rebind.example.com/first'), deps)
      expect(result.cause).toBe('blocked_address')
      expect(server.requests.map((r) => r.url)).toEqual(['/first'])
      expect(connectTo).toHaveBeenCalledTimes(1)
    })
  })

  describe('redirects', () => {
    it('re-validates a redirect to a private address', async () => {
      const target = await httpServer(ok())
      const server = await httpServer((_req, res) => {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' })
        res.end()
      })
      const { deps, connectTo } = makeDeps(
        { 'acme.example.com': [PUBLIC_A] },
        { [PUBLIC_A]: server.port, '169.254.169.254': target.port }
      )
      const result = await probeHttp(get('http://acme.example.com/'), deps)
      expect(result.cause).toBe('blocked_address')
      expect(result.redirects).toBe(1)
      expect(target.requests).toHaveLength(0)
      expect(connectTo).toHaveBeenCalledTimes(1)
    })

    it('handles a redirect to an RFC 1918 host by the allowlist', async () => {
      const target = await httpServer(ok())
      const server = await httpServer((_req, res) => {
        res.writeHead(301, { location: `http://${PRIVATE_V4}/` })
        res.end()
      })
      const { deps } = makeDeps(
        { 'acme.example.com': [PUBLIC_A] },
        { [PUBLIC_A]: server.port, [PRIVATE_V4]: target.port }
      )
      const result = await probeHttp(get('http://acme.example.com/'), deps)
      if (allowlistOn) {
        expect(result.outcome).toBe('up')
        expect(target.requests).toHaveLength(1)
      } else {
        expect(result.cause).toBe('blocked_address')
        expect(target.requests).toHaveLength(0)
      }
    })

    it('stops a redirect loop', async () => {
      const server = await httpServer((req, res) => {
        res.writeHead(302, { location: req.url === '/a' ? '/b' : '/a' })
        res.end()
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const result = await probeHttp(get('http://acme.example.com/a'), deps)
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('redirect_loop')
      expect(server.requests.map((r) => r.url)).toEqual(['/a', '/b'])
    })

    it('follows three hops but not a fourth', async () => {
      const server = await httpServer((req, res) => {
        const n = Number(req.url?.slice(1))
        if (n > 0) {
          res.writeHead(302, { location: `/${n - 1}` })
          res.end()
          return
        }
        ok()(req, res)
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })

      const three = await probeHttp(get('http://acme.example.com/3'), deps)
      expect(three.outcome).toBe('up')
      expect(three.redirects).toBe(3)

      server.requests.length = 0
      const four = await probeHttp(get('http://acme.example.com/4'), deps)
      expect(four.cause).toBe('too_many_redirects')
      expect(server.requests.map((r) => r.url)).toEqual(['/4', '/3', '/2', '/1'])
    })

    it('returns the redirect itself when following is off', async () => {
      const server = await httpServer((_req, res) => {
        res.writeHead(301, { location: 'http://169.254.169.254/' })
        res.end()
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const result = await probeHttp(
        get('http://acme.example.com/', { followRedirects: false, expectedStatus: ['3xx'] }),
        deps
      )
      expect(result.outcome).toBe('up')
      expect(result.statusCode).toBe(301)
      expect(result.sample.headers.location).toBe('http://169.254.169.254/')
    })

    it.each([
      ['a non-HTTP scheme', 'file:///etc/passwd', 'bad_redirect'],
      ['userinfo', 'http://admin:hunter2@other.example.com/', 'bad_redirect'],
      ['a bad port', 'http://acme.example.com:25/', 'blocked_port'],
    ])('refuses a redirect to %s', async (_label, location, cause) => {
      const server = await httpServer((_req, res) => {
        res.writeHead(302, { location })
        res.end()
      })
      const { deps, connectTo } = makeDeps(
        { 'acme.example.com': [PUBLIC_A], 'other.example.com': [PUBLIC_B] },
        { [PUBLIC_A]: server.port, [PUBLIC_B]: server.port }
      )
      const result = await probeHttp(get('http://acme.example.com/'), deps)
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe(cause)
      expect(connectTo).toHaveBeenCalledTimes(1)
      expect(JSON.stringify(result)).not.toContain('hunter2')
    })

    it('drops credentials and secret headers when the origin changes, for good', async () => {
      const other = await httpServer((req, res) => {
        if (req.url === '/hop') {
          res.writeHead(302, { location: 'http://acme.example.com/back' })
          res.end()
          return
        }
        ok()(req, res)
      })
      const origin = await httpServer((req, res) => {
        if (req.url === '/start') {
          res.writeHead(302, { location: '/same' })
          res.end()
          return
        }
        if (req.url === '/same') {
          res.writeHead(307, { location: 'http://other.example.com/hop' })
          res.end()
          return
        }
        ok()(req, res)
      })
      const { deps } = makeDeps(
        { 'acme.example.com': [PUBLIC_A], 'other.example.com': [PUBLIC_B] },
        { [PUBLIC_A]: origin.port, [PUBLIC_B]: other.port }
      )
      const result = await probeHttp(
        get('http://acme.example.com/start', {
          headers: [
            { name: 'Authorization', value: 'Bearer tok_123456' },
            { name: 'Cookie', value: 'session=abcdef' },
            { name: 'X-Api-Key', value: 'key_987654', secret: true },
            { name: 'X-Trace', value: 'trace-1' },
          ],
        }),
        deps
      )
      expect(result.outcome).toBe('up')
      expect(result.redirects).toBe(3)

      const [start, same, back] = origin.requests
      for (const seen of [start, same]) {
        expect(seen.headers.authorization).toBe('Bearer tok_123456')
        expect(seen.headers.cookie).toBe('session=abcdef')
        expect(seen.headers['x-api-key']).toBe('key_987654')
      }
      const hop = other.requests[0]
      for (const seen of [hop, back]) {
        expect(seen.headers.authorization).toBeUndefined()
        expect(seen.headers.cookie).toBeUndefined()
        expect(seen.headers['x-api-key']).toBeUndefined()
        expect(seen.headers['x-trace']).toBe('trace-1')
      }
      expect(back.url).toBe('/back')
    })

    it('turns a POST into a GET without a body on 303, and keeps it on 307', async () => {
      const server = await httpServer((req, res) => {
        if (req.url === '/see-other') {
          res.writeHead(303, { location: '/done' })
          res.end()
          return
        }
        if (req.url === '/temporary') {
          res.writeHead(307, { location: '/done' })
          res.end()
          return
        }
        ok()(req, res)
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const post = { method: 'POST' as const, body: '{"ping":true}' }

      await probeHttp(get('http://acme.example.com/see-other', post), deps)
      expect(server.requests.slice(0, 2).map((r) => [r.method, r.body])).toEqual([
        ['POST', '{"ping":true}'],
        ['GET', ''],
      ])

      server.requests.length = 0
      await probeHttp(get('http://acme.example.com/temporary', post), deps)
      expect(server.requests.map((r) => [r.method, r.body])).toEqual([
        ['POST', '{"ping":true}'],
        ['POST', '{"ping":true}'],
      ])
    })
  })

  describe('slow and oversized responses', () => {
    it('times out a slow-loris body inside one deadline', async () => {
      const server = await httpServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        const timer = setInterval(() => res.write('.'), 50)
        res.on('close', () => clearInterval(timer))
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const started = Date.now()
      const result = await probeHttp(get('http://acme.example.com/', { timeoutMs: 400 }), deps)
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('timeout')
      expect(Date.now() - started).toBeLessThan(2000)
    })

    it('times out a server that never answers', async () => {
      const server = await httpServer(() => {
        /* never responds */
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const result = await probeHttp(get('http://acme.example.com/', { timeoutMs: 300 }), deps)
      expect(result.cause).toBe('timeout')
      expect(result.detail).toBe('response')
    })

    it('counts DNS inside the deadline', async () => {
      const { deps, connectTo } = makeDeps({}, {})
      deps.resolve = () => new Promise(() => {})
      const result = await probeHttp(get('http://slow-dns.example.com/', { timeoutMs: 200 }), deps)
      expect(result.cause).toBe('timeout')
      expect(result.detail).toBe('dns')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it('reads a huge body only up to the cap and still answers', async () => {
      const chunk = Buffer.alloc(64 * 1024, 'x')
      let sent = 0
      const server = await httpServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        const pump = () => {
          while (sent < 50 * 1024 * 1024) {
            sent += chunk.length
            if (!res.write(chunk)) {
              res.once('drain', pump)
              return
            }
          }
          res.end('needle')
        }
        res.on('close', () => {
          sent = Number.POSITIVE_INFINITY
        })
        pump()
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const result = await probeHttp(
        get('http://acme.example.com/', {
          keyword: { text: 'needle', mode: 'present' },
          maxBodyBytes: 256 * 1024,
        }),
        deps
      )
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('keyword_missing')
      expect(result.bodyTruncated).toBe(true)
      expect(Buffer.byteLength(result.sample.bodyExcerpt)).toBeLessThanOrEqual(1024)
    })
  })

  describe('ports, schemes, methods and URLs', () => {
    it.each([25, 22, 6667, 10080, 0])('refuses the bad port %i', async (port) => {
      const { deps, resolve, connectTo } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, {})
      const result = await probeHttp(get(`http://acme.example.com:${port}/`), deps)
      expect(result.cause).toBe('blocked_port')
      expect(resolve).not.toHaveBeenCalled()
      expect(connectTo).not.toHaveBeenCalled()
    })

    it.each([
      'ftp://acme.example.com/',
      'file:///etc/passwd',
      'gopher://acme.example.com/',
      'nope',
    ])('refuses %s', async (url) => {
      const { deps, connectTo } = makeDeps({}, {})
      const result = await probeHttp(get(url), deps)
      expect(result.cause).toBe('invalid_url')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it('refuses userinfo in the URL and never sends it', async () => {
      const server = await httpServer(ok())
      const { deps, connectTo } = makeDeps(
        { 'acme.example.com': [PUBLIC_A] },
        { [PUBLIC_A]: server.port }
      )
      const result = await probeHttp(get('http://admin:hunter2@acme.example.com/'), deps)
      expect(result.cause).toBe('invalid_url')
      expect(connectTo).not.toHaveBeenCalled()
      expect(JSON.stringify(result)).not.toContain('hunter2')
    })

    it('refuses methods other than GET, HEAD and POST', async () => {
      const { deps, connectTo } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, {})
      const result = await probeHttp(
        { url: 'http://acme.example.com/', method: 'DELETE' as never },
        deps
      )
      expect(result.cause).toBe('invalid_request')
      expect(connectTo).not.toHaveBeenCalled()
    })

    it('refuses header values that would split the request', async () => {
      const server = await httpServer(ok())
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const result = await probeHttp(
        get('http://acme.example.com/', {
          headers: [{ name: 'X-Trace', value: 'a\r\nX-Injected: 1' }],
        }),
        deps
      )
      expect(result.cause).toBe('invalid_request')
      expect(server.requests).toHaveLength(0)
    })
  })

  describe('failures', () => {
    it('reports a refused connection', async () => {
      const port = await deadPort()
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: port })
      const result = await probeHttp(get('http://acme.example.com/'), deps)
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('connection_refused')
    })

    it('reports a name that does not resolve', async () => {
      const { deps } = makeDeps({}, {})
      const result = await probeHttp(get('http://missing.example.com/'), deps)
      expect(result.cause).toBe('dns')
    })

    it('reports a target that does not speak HTTP', async () => {
      const server = createTcpServer((socket) => socket.end('SSH-2.0-not-http\r\n'))
      const port = await listen(server)
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: port })
      const result = await probeHttp(get('http://acme.example.com/'), deps)
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('connection')
    })

    it('reports an unexpected status code, with a sample and no request headers', async () => {
      const server = await httpServer((_req, res) => {
        res.writeHead(503, {
          'content-type': 'text/plain',
          'set-cookie': 'a=b',
          'retry-after': '30',
        })
        res.end('maintenance')
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const result = await probeHttp(
        get('http://acme.example.com/health?token=abc', {
          headers: [{ name: 'Authorization', value: 'Bearer tok_123456' }],
        }),
        deps
      )
      expect(result.outcome).toBe('down')
      expect(result.cause).toBe('status_code')
      expect(result.statusCode).toBe(503)
      expect(result.sample).toEqual({
        method: 'GET',
        url: 'http://acme.example.com/health?token=redacted',
        statusLine: 'HTTP/1.1 503 Service Unavailable',
        headers: { 'content-type': 'text/plain', 'retry-after': '30', date: expect.any(String) },
        bodyExcerpt: 'maintenance',
      })
      expect(JSON.stringify(result)).not.toContain('tok_123456')
    })

    it('accepts the configured status codes and classes', async () => {
      const server = await httpServer((_req, res) => {
        res.writeHead(404)
        res.end()
      })
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      expect(
        (await probeHttp(get('http://acme.example.com/', { expectedStatus: [404] }), deps)).outcome
      ).toBe('up')
      expect(
        (await probeHttp(get('http://acme.example.com/', { expectedStatus: ['4xx'] }), deps))
          .outcome
      ).toBe('up')
      expect((await probeHttp(get('http://acme.example.com/'), deps)).cause).toBe('status_code')
    })
  })

  describe('keywords', () => {
    it('checks present and absent, case-sensitive by default', async () => {
      const server = await httpServer(ok('Status: All Systems Operational'))
      const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: server.port })
      const run = (keyword: ProbeRequest['keyword']) =>
        probeHttp(get('http://acme.example.com/', { keyword }), deps)

      expect((await run({ text: 'Operational', mode: 'present' })).outcome).toBe('up')
      expect((await run({ text: 'operational', mode: 'present' })).cause).toBe('keyword_missing')
      expect(
        (await run({ text: 'operational', mode: 'present', caseInsensitive: true })).outcome
      ).toBe('up')
      expect((await run({ text: 'Outage', mode: 'absent' })).outcome).toBe('up')
      expect((await run({ text: 'SYSTEMS', mode: 'absent', caseInsensitive: true })).cause).toBe(
        'keyword_present'
      )
    })
  })

  describe('concurrency caps', () => {
    it('holds a probe while the host is at its cap and gives up without blaming the target', async () => {
      const server = await httpServer((_req, res) => {
        setTimeout(() => ok()(_req, res), 300)
      })
      const limiter = new ProbeLimiter({ perProcess: 100, perHost: 1, perAddress: 1 })
      const { deps } = makeDeps(
        { 'acme.example.com': [PUBLIC_A] },
        { [PUBLIC_A]: server.port },
        { limiter }
      )
      const first = probeHttp(get('http://acme.example.com/', { timeoutMs: 2000 }), deps)
      const second = await probeHttp(get('http://acme.example.com/', { timeoutMs: 100 }), deps)
      expect(second.outcome).toBe('not_checked')
      expect(second.cause).toBe('busy')
      expect((await first).outcome).toBe('up')
      expect(server.requests).toHaveLength(1)
    })

    it('a probe waiting on a busy host leaves its process slot to probes of other hosts', async () => {
      const slow = await httpServer((_req, res) => {
        setTimeout(() => ok()(_req, res), 400)
      })
      const fast = await httpServer(ok())
      const limiter = new ProbeLimiter({ perProcess: 2, perHost: 1, perAddress: 1 })
      const { deps } = makeDeps(
        { 'slow.example.com': [PUBLIC_A], 'fast.example.com': [PUBLIC_B] },
        { [PUBLIC_A]: slow.port, [PUBLIC_B]: fast.port },
        { limiter }
      )
      const first = probeHttp(get('http://slow.example.com/', { timeoutMs: 2000 }), deps)
      const queued = probeHttp(get('http://slow.example.com/', { timeoutMs: 1000 }), deps)
      await new Promise((resolve) => setTimeout(resolve, 50))
      const other = await probeHttp(get('http://fast.example.com/', { timeoutMs: 150 }), deps)
      expect(other.outcome).toBe('up')
      expect((await first).outcome).toBe('up')
      expect((await queued).outcome).toBe('up')
      expect(limiter.inFlight('process', '')).toBe(0)
      expect(limiter.inFlight('host', 'slow.example.com')).toBe(0)
    })

    it('bounds host name lookups; a stuck lookup keeps its slot until it settles and blames no other target', async () => {
      const server = await httpServer(ok())
      const limiter = new ProbeLimiter({
        perProcess: 100,
        perHost: 100,
        perAddress: 100,
        lookups: 1,
      })
      let settleStuck: () => void = () => {}
      const resolve = vi.fn((host: string) => {
        if (host === 'stuck.example.com') {
          return new Promise<Array<{ address: string; family: number }>>((done) => {
            settleStuck = () => done([{ address: PUBLIC_A, family: 4 }])
          })
        }
        return Promise.resolve([{ address: PUBLIC_A, family: 4 }])
      })
      const deps: ProbeDeps = {
        resolve,
        connectTo: () => ({ host: '127.0.0.1', port: server.port }),
        ownAddresses: new Set<string>(),
        limiter,
      }
      const stuck = await probeHttp(get('http://stuck.example.com/', { timeoutMs: 100 }), deps)
      expect(stuck.outcome).toBe('down')
      expect(stuck.cause).toBe('timeout')
      // The lookup still runs: its slot is not free yet.
      expect(limiter.inFlight('lookup', '')).toBe(1)
      const waiting = await probeHttp(get('http://acme.example.com/', { timeoutMs: 100 }), deps)
      expect(waiting.outcome).toBe('not_checked')
      expect(waiting.cause).toBe('busy')
      settleStuck()
      await new Promise((r) => setTimeout(r, 10))
      expect(limiter.inFlight('lookup', '')).toBe(0)
      expect((await probeHttp(get('http://acme.example.com/'), deps)).outcome).toBe('up')
      expect(limiter.inFlight('lookup', '')).toBe(0)
    })
  })
})

describe('probe client over TLS', () => {
  let dir: string
  let cert: Buffer
  let key: Buffer
  let otherCert: Buffer
  let otherKey: Buffer

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'probe-tls-'))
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
    ;[cert, key] = make('acme', 'acme.example.com')
    ;[otherCert, otherKey] = make('other', 'other.example.com')
  })
  afterAll(() => rmSync(dir, { recursive: true, force: true }))

  async function httpsServer(serverCert: Buffer, serverKey: Buffer) {
    const server = createHttpsServer({ cert: serverCert, key: serverKey }, (_req, res) => {
      res.writeHead(200)
      res.end('secure')
    })
    return listen(server)
  }

  it('reads the certificate and the days until it expires', async () => {
    const port = await httpsServer(cert, key)
    const validTo = new Date(new X509Certificate(cert).validTo).getTime()
    const { deps } = makeDeps(
      { 'acme.example.com': [PUBLIC_A] },
      { [PUBLIC_A]: port },
      { ca: cert, now: () => validTo - 10.5 * 86_400_000 }
    )
    const result = await probeHttp(get('https://acme.example.com/'), deps)
    expect(result.outcome).toBe('up')
    expect(result.certDaysLeft).toBe(10)
    expect(result.timings.tlsMs).not.toBeNull()
  })

  it('fails an untrusted certificate as a TLS failure', async () => {
    const port = await httpsServer(cert, key)
    const { deps } = makeDeps({ 'acme.example.com': [PUBLIC_A] }, { [PUBLIC_A]: port })
    const result = await probeHttp(get('https://acme.example.com/'), deps)
    expect(result.outcome).toBe('down')
    expect(result.cause).toBe('tls')
  })

  it('checks the certificate against the host name, not the pinned address', async () => {
    const port = await httpsServer(otherCert, otherKey)
    const { deps } = makeDeps(
      { 'acme.example.com': [PUBLIC_A] },
      { [PUBLIC_A]: port },
      { ca: otherCert }
    )
    const result = await probeHttp(get('https://acme.example.com/'), deps)
    expect(result.outcome).toBe('down')
    expect(result.cause).toBe('tls')
  })
})
