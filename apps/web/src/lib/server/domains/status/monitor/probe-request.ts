/**
 * What a probe may send, and the checks that need no network: methods, header
 * names and values, reserved headers, body size, URL scheme, userinfo and the
 * fetch standard's bad ports. `probe-client.ts` runs these on the request and
 * again on every redirect hop.
 */
export const PROBE_METHODS = ['GET', 'HEAD', 'POST'] as const
export type ProbeMethod = (typeof PROBE_METHODS)[number]

export const DEFAULT_PROBE_TIMEOUT_MS = 10_000
export const MAX_PROBE_TIMEOUT_MS = 30_000
export const DEFAULT_CONNECT_TIMEOUT_MS = 5_000
export const DEFAULT_MAX_BODY_BYTES = 128 * 1024
const MAX_PROBE_REQUEST_BODY_BYTES = 16 * 1024
export const MAX_REDIRECTS = 3

/** The fetch standard's bad ports (https://fetch.spec.whatwg.org/#bad-port), plus 0. */
const BAD_PORTS = new Set([
  0, 1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102,
  103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465,
  512, 513, 514, 515, 526, 530, 531, 532, 540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993,
  995, 1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668,
  6669, 6679, 6697, 10080,
])

/** Whether a port is refused for every probe: outside 1 to 65535, or on the bad-port list. */
export function isBadPort(port: number): boolean {
  return !Number.isInteger(port) || port < 1 || port > 65_535 || BAD_PORTS.has(port)
}

export const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** Dropped once a redirect changes origin, along with headers marked secret. */
export const CREDENTIAL_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization'])

/** Request-body headers dropped when a redirect turns the request into a GET. */
export const BODY_HEADERS = new Set([
  'content-encoding',
  'content-language',
  'content-location',
  'content-type',
])

/** Headers the probe sets itself or that control framing; a caller may not set them. */
const RESERVED_HEADERS = new Set([
  'accept-encoding',
  'connection',
  'content-length',
  'expect',
  'host',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'user-agent',
])

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/

export type StatusExpectation = number | '1xx' | '2xx' | '3xx' | '4xx' | '5xx'

export interface ProbeHeader {
  name: string
  value: string
  /** Dropped on a cross-origin redirect and scrubbed from the sample. */
  secret?: boolean
}

export interface ProbeKeyword {
  text: string
  /** `present` fails when the text is missing; `absent` fails when it is found. */
  mode: 'present' | 'absent'
  caseInsensitive?: boolean
}

export interface ProbeRequest {
  url: string
  method?: ProbeMethod
  headers?: ProbeHeader[]
  /** POST only. */
  body?: string
  /** Status codes or classes that count as up. Default `['2xx']`. */
  expectedStatus?: StatusExpectation[]
  keyword?: ProbeKeyword
  /** Default true. When false a 3xx is the final response. */
  followRedirects?: boolean
  timeoutMs?: number
  connectTimeoutMs?: number
  maxBodyBytes?: number
}

export type ProbeCause =
  | 'timeout'
  | 'dns'
  | 'connection_refused'
  | 'connection'
  | 'tls'
  /** A Port check's TLS handshake failed, the certificate check included. */
  | 'tls_handshake'
  /** A DNS check's name has no records of the asked type. */
  | 'dns_no_records'
  /** A DNS check's resolver failed or refused to answer. */
  | 'dns_server'
  /** A DNS check's answers do not match the expected value. */
  | 'dns_mismatch'
  | 'status_code'
  | 'keyword_missing'
  | 'keyword_present'
  | 'blocked_address'
  | 'blocked_port'
  | 'invalid_url'
  | 'invalid_request'
  | 'bad_redirect'
  | 'redirect_loop'
  | 'too_many_redirects'
  /** Our own concurrency cap held the probe past its deadline; the target was not checked. */
  | 'busy'

export class ProbeFailure extends Error {
  constructor(
    readonly cause: ProbeCause,
    readonly detail: string | null = null
  ) {
    super(cause)
  }
}

export function matchesExpectation(
  status: number,
  expected: readonly StatusExpectation[]
): boolean {
  return expected.some((e) =>
    typeof e === 'number' ? e === status : Math.floor(status / 100) === Number(e[0])
  )
}

function hasBadHeaderValue(value: string): boolean {
  for (const ch of value) {
    const code = ch.charCodeAt(0)
    if ((code < 0x20 && code !== 0x09) || code === 0x7f) return true
  }
  return false
}

export function validateRequest(request: ProbeRequest): ProbeFailure | null {
  const method = request.method ?? 'GET'
  if (!PROBE_METHODS.includes(method)) return new ProbeFailure('invalid_request', 'method')
  if (request.body !== undefined && method !== 'POST') {
    return new ProbeFailure('invalid_request', 'body')
  }
  if (
    request.body !== undefined &&
    Buffer.byteLength(request.body) > MAX_PROBE_REQUEST_BODY_BYTES
  ) {
    return new ProbeFailure('invalid_request', 'body_too_large')
  }
  if (request.keyword && method === 'HEAD') return new ProbeFailure('invalid_request', 'keyword')
  for (const header of request.headers ?? []) {
    const name = header.name.toLowerCase()
    if (!HEADER_NAME.test(header.name)) return new ProbeFailure('invalid_request', 'header')
    if (RESERVED_HEADERS.has(name) || name.startsWith('proxy-') || name.startsWith(':')) {
      return new ProbeFailure('invalid_request', 'header')
    }
    if (hasBadHeaderValue(header.value)) return new ProbeFailure('invalid_request', 'header')
  }
  return null
}

/** Parse and check one hop's URL. Never resolves anything. */
export function checkHopUrl(raw: string, base: URL | undefined, onFail: ProbeCause): URL {
  let url: URL
  try {
    url = new URL(raw, base)
  } catch {
    throw new ProbeFailure(onFail, 'url')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new ProbeFailure(onFail, 'scheme')
  }
  if (url.username || url.password) throw new ProbeFailure(onFail, 'userinfo')
  url.hash = ''
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  if (isBadPort(port)) throw new ProbeFailure('blocked_port', String(port))
  return url
}
