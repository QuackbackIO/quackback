/**
 * The monitor fake target: the site an uptime monitor checks, scripted by the
 * test. It answers http and https on `monitor-target.localhost` and on every
 * name under it, so a test can spread monitors over many hosts. The app's
 * probes may reach it only behind the e2e harness gate
 * (src/lib/server/e2e-harness/monitors.ts).
 *
 * Target URL:  http(s)://monitor-target.localhost:<port>/t/<key>[/...]
 *   Answers each request for <key> as scripted (unscripted: 200 "ok"), and
 *   records it. A test uses its own key, so parallel tests never see each
 *   other's answers.
 * Certificates (https): `days<N>.monitor-target.localhost` for N in
 *   `CERT_DAYS` gets a certificate that expires in N days; every other name
 *   gets the 90-day one for `monitor-target.localhost`, which only that name
 *   matches. All are signed by the stand-ins' CA (./tls.ts), which the app
 *   trusts through NODE_EXTRA_CA_CERTS.
 *
 * Port monitors: a TCP listener on <tcp port> (every name under the target
 *   resolves to loopback) that accepts connections and says nothing, until a
 *   test stops it accepting, when connections are refused.
 * DNS monitors: a DNS stub on udp 127.0.0.1:<dns port>, answering each name as
 *   scripted (unscripted: NXDOMAIN). A test scripts names of its own.
 *
 * Control API (http://127.0.0.1:<control port>, via e2e/support/monitor-target-client.ts):
 *   POST /__target/keys/<key>      a script: { status, body, delayMs, hang, redirect, slowBody }
 *   GET  /__target/requests?key=   recorded requests, oldest first
 *   POST /__target/tcp             { accept: boolean }: open or close the TCP listener
 *   POST /__target/dns/<name>      a DNS script: { records, rcode, drop }
 *   GET  /__target/health
 *
 * Run: bun e2e/support/stand-ins/monitor-target.ts   (ports from support.env)
 */
import { createServer, type Server, type Socket } from 'node:net'
import { DnsStub } from '../../../src/lib/server/domains/status/monitor/__tests__/dns-stub'
import { MONITOR_TARGET_HOSTNAME, supportEnv } from '../env'
import { ensureStandInCertificates, issueCertificate } from './tls'

export type { DnsStubScript } from '../../../src/lib/server/domains/status/monitor/__tests__/dns-stub'

export interface TargetScript {
  /** The status code to answer with. Default 200. */
  status?: number
  /** The response body. Default "ok". */
  body?: string
  /** Wait this long before answering. */
  delayMs?: number
  /** Never answer: the probe times out. */
  hang?: boolean
  /** Answer 302 to this URL. */
  redirect?: string
  /** Stream an endless body slowly: the probe's body cap or deadline must stop it. */
  slowBody?: boolean
}

export interface TargetRequest {
  at: string
  key: string
  method: string
  host: string
  path: string
  userAgent: string
  secure: boolean
}

/** The days-left choices for a certificate: `days<N>.monitor-target.localhost`. */
export const CERT_DAYS = [5, 10, 400] as const
const DEFAULT_CERT_DAYS = 90
const MAX_RECORDED = 20_000

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

if (import.meta.main) {
  const env = supportEnv()
  ensureStandInCertificates(env)
  const ca = { certPath: env.caCertPath, keyPath: env.caKeyPath }

  const scripts = new Map<string, TargetScript>()
  const requests: TargetRequest[] = []

  const answer = (secure: boolean) => async (req: Request) => {
    const url = new URL(req.url)
    const match = /^\/t\/([A-Za-z0-9._-]+)/.exec(url.pathname)
    if (!match) return new Response('not a target path', { status: 404 })
    const key = match[1]
    requests.push({
      at: new Date().toISOString(),
      key,
      method: req.method,
      host: req.headers.get('host') ?? '',
      path: url.pathname,
      userAgent: req.headers.get('user-agent') ?? '',
      secure,
    })
    if (requests.length > MAX_RECORDED) requests.splice(0, requests.length - MAX_RECORDED)

    const script = scripts.get(key) ?? {}
    if (script.hang) {
      // Never answers; the probe's deadline ends it.
      return new Promise<Response>(() => {})
    }
    if (script.delayMs) await sleep(script.delayMs)
    if (script.redirect) {
      return new Response(null, { status: 302, headers: { location: script.redirect } })
    }
    if (script.slowBody) {
      const chunk = new TextEncoder().encode('x'.repeat(16 * 1024))
      let timer: ReturnType<typeof setInterval> | undefined
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          timer = setInterval(() => {
            try {
              controller.enqueue(chunk)
            } catch {
              clearInterval(timer)
            }
          }, 50)
        },
        cancel() {
          clearInterval(timer)
        },
      })
      return new Response(body, {
        status: script.status ?? 200,
        headers: { 'content-type': 'text/plain' },
      })
    }
    return new Response(script.body ?? 'ok', {
      status: script.status ?? 200,
      headers: { 'content-type': 'text/html; charset=utf-8' },
    })
  }

  const certificate = (hostname: string, days: number) => ({
    serverName: hostname,
    ...issueCertificate([hostname], days, ca),
  })

  // `::` takes IPv4 too: *.localhost resolves to ::1 first on some machines,
  // 127.0.0.1 on others. No idle timeout, so a hanging answer stays open.
  Bun.serve({
    port: env.monitorTargetHttpPort,
    hostname: '::',
    idleTimeout: 0,
    fetch: answer(false),
  })
  Bun.serve({
    port: env.monitorTargetHttpsPort,
    hostname: '::',
    idleTimeout: 0,
    tls: [
      certificate(MONITOR_TARGET_HOSTNAME, DEFAULT_CERT_DAYS),
      ...CERT_DAYS.map((days) => certificate(`days${days}.${MONITOR_TARGET_HOSTNAME}`, days)),
    ],
    fetch: answer(true),
  })

  // Port monitors: accept, say nothing, and let the probe close.
  const sockets = new Set<Socket>()
  let tcp: Server | null = null
  const openTcp = () =>
    new Promise<void>((resolve, reject) => {
      if (tcp) return resolve()
      const server = createServer((socket) => {
        sockets.add(socket)
        socket.on('error', () => {})
        socket.on('close', () => sockets.delete(socket))
      })
      server.once('error', reject)
      server.listen(env.monitorTargetTcpPort, '::', () => {
        tcp = server
        resolve()
      })
    })
  const closeTcp = () =>
    new Promise<void>((resolve) => {
      const server = tcp
      tcp = null
      if (!server) return resolve()
      for (const socket of sockets) socket.destroy()
      server.close(() => resolve())
    })
  await openTcp()

  const dns = new DnsStub()
  await dns.start(env.monitorDnsPort, '127.0.0.1')

  Bun.serve({
    port: env.monitorTargetControlPort,
    hostname: '127.0.0.1',
    fetch: async (req) => {
      const url = new URL(req.url)
      if (url.pathname === '/__target/health') return Response.json({ ok: true })
      if (url.pathname === '/__target/requests' && req.method === 'GET') {
        const key = url.searchParams.get('key')
        return Response.json(requests.filter((r) => !key || r.key === key))
      }
      if (url.pathname === '/__target/tcp' && req.method === 'POST') {
        const { accept } = (await req.json()) as { accept: boolean }
        await (accept ? openTcp() : closeTcp())
        return Response.json({ ok: true })
      }
      const dnsMatch = /^\/__target\/dns\/([A-Za-z0-9._-]+)$/.exec(url.pathname)
      if (dnsMatch && req.method === 'POST') {
        dns.set(dnsMatch[1], await req.json())
        return Response.json({ ok: true })
      }
      const keyMatch = /^\/__target\/keys\/([A-Za-z0-9._-]+)$/.exec(url.pathname)
      if (keyMatch && req.method === 'POST') {
        const text = await req.text()
        scripts.set(keyMatch[1], (text ? JSON.parse(text) : {}) as TargetScript)
        return Response.json({ ok: true })
      }
      return Response.json({ error: 'unknown control path' }, { status: 404 })
    },
  })
  process.stdout.write(
    `monitor target on ${MONITOR_TARGET_HOSTNAME}:${env.monitorTargetHttpPort} (http) and ` +
      `:${env.monitorTargetHttpsPort} (https) and :${env.monitorTargetTcpPort} (tcp), ` +
      `DNS on udp 127.0.0.1:${env.monitorDnsPort}, control on ${env.monitorTargetControlUrl}\n`
  )
}
