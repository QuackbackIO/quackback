/**
 * One HTTP(S) request on a fresh connection to an address the probe already
 * checked. The socket goes to `target` (the checked address); the Host header,
 * TLS SNI and certificate identity use the URL's real host name. The body read
 * stops at the cap and the connection is dropped as soon as the answer is
 * known.
 */
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { isIP, type Socket } from 'node:net'
import { checkServerIdentity, type PeerCertificate, type TLSSocket } from 'node:tls'
import { ProbeFailure, type ProbeHeader, type ProbeMethod } from './probe-request'

const MAX_RESPONSE_HEADER_BYTES = 16 * 1024

export type Phase = 'queue' | 'dns' | 'connect' | 'tls' | 'response' | 'body'

export interface HopResponse {
  statusCode: number
  statusLine: string
  headers: IncomingMessage['headers']
  body: Buffer | null
  truncated: boolean
  cert: PeerCertificate | null
}

export interface SendOptions {
  url: URL
  hostname: string
  isHttps: boolean
  target: { host: string; port: number }
  method: ProbeMethod
  headers: ProbeHeader[]
  body: string | undefined
  userAgent: string
  ca: string | Buffer | undefined
  connectTimeoutMs: number
  maxBodyBytes: number
  signal: AbortSignal
  wantBody: (status: number) => boolean
  onPhase: (phase: Phase, elapsedMs: number) => void
}

/** One request on a fresh connection to an already checked address. */
export function sendOnce(opts: SendOptions): Promise<HopResponse> {
  return new Promise<HopResponse>((resolve, reject) => {
    const started = performance.now()
    const elapsed = () => performance.now() - started
    let settled = false
    let cert: PeerCertificate | null = null

    const headers: Record<string, string> = {}
    for (const header of opts.headers) headers[header.name.toLowerCase()] = header.value
    headers.host = opts.url.host
    headers['user-agent'] = opts.userAgent
    headers['accept-encoding'] = 'identity'
    headers.accept ??= '*/*'
    headers.connection = 'close'
    if (opts.body !== undefined) headers['content-length'] = String(Buffer.byteLength(opts.body))

    const ipLiteral = isIP(opts.hostname) !== 0
    let req: ReturnType<typeof httpRequest>
    try {
      req = (opts.isHttps ? httpsRequest : httpRequest)({
        host: opts.target.host,
        port: opts.target.port,
        path: `${opts.url.pathname}${opts.url.search}`,
        method: opts.method,
        headers,
        agent: false,
        signal: opts.signal,
        maxHeaderSize: MAX_RESPONSE_HEADER_BYTES,
        insecureHTTPParser: false,
        ...(opts.isHttps
          ? {
              servername: ipLiteral ? undefined : opts.hostname,
              ca: opts.ca,
              rejectUnauthorized: true,
              checkServerIdentity: (_host: string, peer: PeerCertificate) =>
                checkServerIdentity(opts.hostname, peer),
            }
          : {}),
      })
    } catch (error) {
      reject(error)
      return
    }

    const connectTimer = setTimeout(
      () => fail(new ProbeFailure('timeout', 'connect')),
      opts.connectTimeoutMs
    )

    function fail(error: unknown) {
      if (settled) return
      settled = true
      clearTimeout(connectTimer)
      req.destroy()
      reject(error)
    }

    req.on('socket', (socket: Socket) => {
      socket.once('connect', () => {
        clearTimeout(connectTimer)
        opts.onPhase(opts.isHttps ? 'tls' : 'response', elapsed())
      })
      if (opts.isHttps) {
        socket.once('secureConnect', () => {
          cert = (socket as TLSSocket).getPeerCertificate()
          opts.onPhase('response', elapsed())
        })
      }
    })

    req.on('response', (res: IncomingMessage) => {
      opts.onPhase('body', elapsed())
      const statusCode = res.statusCode ?? 0
      const statusLine =
        `HTTP/${res.httpVersion} ${statusCode} ${res.statusMessage ?? ''}`.trimEnd()
      const chunks: Buffer[] = []
      let total = 0
      let truncated = false

      const done = () => {
        if (settled) return
        settled = true
        clearTimeout(connectTimer)
        resolve({
          statusCode,
          statusLine,
          headers: res.headers,
          body: opts.wantBody(statusCode) ? Buffer.concat(chunks) : null,
          truncated,
          cert,
        })
        // Nothing more is read from this connection.
        req.destroy()
      }

      if (!opts.wantBody(statusCode) || opts.method === 'HEAD') {
        done()
        return
      }
      res.on('data', (chunk: Buffer) => {
        if (settled) return
        const room = opts.maxBodyBytes - total
        if (chunk.length >= room) {
          if (room > 0) chunks.push(chunk.subarray(0, room))
          total = opts.maxBodyBytes
          truncated = true
          done()
          return
        }
        chunks.push(chunk)
        total += chunk.length
      })
      res.on('end', done)
      res.on('aborted', () => fail(new ProbeFailure('connection', 'aborted')))
      res.on('error', fail)
    })

    req.on('error', fail)
    req.end(opts.body)
  })
}
