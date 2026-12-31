/**
 * The size cap every request body meets before any route, server function or
 * middleware reads it. The server entry applies it, so a handler that calls
 * `request.json()`, `request.text()` or `request.formData()` reads at most the
 * limit of its path.
 *
 * A route that accepts larger bodies gets a row in REQUEST_BODY_LIMITS. A row
 * is a ceiling for the path, not the route's own rule: routes that check a
 * tighter or per-file size keep doing so and answer with their own message.
 *
 * This module is loaded by the server entry and stays light, so the caps are
 * literal numbers. `request-body-limit.test.ts` pins each row to the constant
 * the route itself enforces.
 */
import { logger } from '@/lib/server/logger'
import { readBodyWithLimit } from '@/lib/server/utils/read-body'

const log = logger.child({ component: 'request-body-limit' })

const KB = 1024
const MB = 1024 * KB

/** Paths with no row: server functions, the REST API and page requests. */
export const DEFAULT_REQUEST_BODY_LIMIT = 4 * MB

/** JSON and form endpoints that answer callers who have not signed in. */
export const PUBLIC_REQUEST_BODY_LIMIT = 1 * MB

/** The largest stored file (a video) plus the multipart framing around it. */
const FILE_UPLOAD_LIMIT = 101 * MB

/** The largest knowledge document, with room for the route to refuse a larger one itself. */
const KNOWLEDGE_DOCUMENT_LIMIT = 51 * MB

/** How long a large upload may go quiet before its connection is closed. */
export const UPLOAD_IDLE_TIMEOUT_SECONDS = 60

interface BodyLimitRule {
  /** An exact path, or a path prefix when it ends with a slash. */
  path: string
  maxBytes: number
}

/**
 * Checked top to bottom, first match wins, so a specific path sits above the
 * prefix that would otherwise claim it.
 */
export const REQUEST_BODY_LIMITS: readonly BodyLimitRule[] = [
  // File and media uploads.
  { path: '/api/upload/', maxBytes: FILE_UPLOAD_LIMIT },
  { path: '/api/portal/upload', maxBytes: FILE_UPLOAD_LIMIT },
  { path: '/api/portal/files', maxBytes: FILE_UPLOAD_LIMIT },
  { path: '/api/widget/upload', maxBytes: FILE_UPLOAD_LIMIT },
  { path: '/api/widget/files', maxBytes: FILE_UPLOAD_LIMIT },
  { path: '/api/v1/files', maxBytes: FILE_UPLOAD_LIMIT },
  { path: '/api/storage/', maxBytes: KNOWLEDGE_DOCUMENT_LIMIT },
  { path: '/api/admin/assistant/documents/upload', maxBytes: KNOWLEDGE_DOCUMENT_LIMIT },
  { path: '/api/v1/ai/documents', maxBytes: KNOWLEDGE_DOCUMENT_LIMIT },
  { path: '/api/v1/ai/documents/', maxBytes: KNOWLEDGE_DOCUMENT_LIMIT },
  { path: '/api/import', maxBytes: 11 * MB },
  // Inbound email carries attachments as base64 inside the event. The route
  // refuses past 40 MB in its own words; this sits just above it.
  { path: '/api/chat/email/inbound', maxBytes: 41 * MB },
  // A tool call can carry a base64 file. The endpoint reads at most its own
  // cap and refuses anything larger with a message that says where a big
  // file goes instead, so the ceiling leaves room for that answer.
  { path: '/api/mcp', maxBytes: 16 * MB },
  // Operator endpoints, whose largest batch is refused by its own route at 4 MB.
  { path: '/api/internal/', maxBytes: 5 * MB },
  // Public endpoints: sign-in and OAuth, the widget, webhooks, analytics.
  { path: '/api/auth/', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/api/widget/', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/api/widget-sso', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/api/integrations/', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/api/chat/', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/api/track', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/api/plg-events', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/api/devices', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/oauth/', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/auth/', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
  { path: '/unsubscribe', maxBytes: PUBLIC_REQUEST_BODY_LIMIT },
]

function matchingRule(pathname: string): BodyLimitRule | undefined {
  return REQUEST_BODY_LIMITS.find((rule) =>
    rule.path.endsWith('/')
      ? pathname.startsWith(rule.path)
      : pathname === rule.path || pathname === `${rule.path}/`
  )
}

/** The most bytes a request to `pathname` may carry. */
export function requestBodyLimit(pathname: string): number {
  return matchingRule(pathname)?.maxBytes ?? DEFAULT_REQUEST_BODY_LIMIT
}

export function payloadTooLargeResponse(): Response {
  return Response.json(
    { error: 'Request body too large', code: 'REQUEST_TOO_LARGE' },
    { status: 413 }
  )
}

/** Raised into the body stream of a request that sends more than its limit. */
export class RequestBodyTooLargeError extends Error {
  constructor(maxBytes: number) {
    super(`Request body exceeds ${maxBytes} bytes`)
    this.name = 'RequestBodyTooLargeError'
  }
}

export interface LimitedRequest {
  /** The request to hand on: the original, or one whose body stops at the limit. */
  request: Request
  /** True once the body has sent more than the limit. */
  exceeded: () => boolean
}

const notExceeded = () => false

/**
 * Apply the path's limit to `request`. Returns a 413 response when the body
 * is over it. Otherwise returns the request to pass on, together with a flag
 * the caller reads after the handler has run.
 *
 * A body with a valid Content-Length is framed by the HTTP server at that
 * length, so the declared number is the whole check and the request passes
 * through untouched.
 *
 * A body without one (chunked) has to be counted. Up to the default limit it
 * is read here, so an oversized one is refused before any handler runs and a
 * handler never sees half a body. On the paths with a larger limit the body
 * is counted as the handler reads it and its stream fails past the limit:
 * those handlers decide who is asking before they read, and a large upload
 * is not held in memory ahead of that decision.
 */
export async function limitRequestBody(request: Request): Promise<LimitedRequest | Response> {
  if (request.method === 'GET' || request.method === 'HEAD' || !request.body) {
    return { request, exceeded: notExceeded }
  }
  const maxBytes = requestBodyLimit(new URL(request.url).pathname)
  if (maxBytes > DEFAULT_REQUEST_BODY_LIMIT) allowSlowUpload(request)

  const header = request.headers.get('content-length')
  if (header !== null && /^\d+$/.test(header.trim())) {
    if (Number(header) > maxBytes) return payloadTooLargeResponse()
    return { request, exceeded: notExceeded }
  }

  if (maxBytes <= DEFAULT_REQUEST_BODY_LIMIT) {
    const bytes = await readBodyWithLimit(request, maxBytes)
    if (bytes === null) return payloadTooLargeResponse()
    return { request: withBody(request, bytes), exceeded: notExceeded }
  }

  let exceeded = false
  let total = 0
  const reader = request.body.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read()
      if (done) {
        controller.close()
        return
      }
      total += value.byteLength
      if (total > maxBytes) {
        exceeded = true
        await reader.cancel().catch(() => undefined)
        controller.error(new RequestBodyTooLargeError(maxBytes))
        return
      }
      controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
  return { request: withBody(request, body), exceeded: () => exceeded }
}

/**
 * Bun closes a connection after 10 idle seconds, and it can count a steady
 * trickle of small chunks as idle. A large file on a slow connection needs
 * longer. Call it with the original request, which carries the server handle.
 */
function allowSlowUpload(request: Request): void {
  const { runtime } = request as Request & {
    runtime?: { bun?: { server?: Pick<Bun.Server<unknown>, 'timeout'> } }
  }
  runtime?.bun?.server?.timeout(request, UPLOAD_IDLE_TIMEOUT_SECONDS)
}

/** `request` with `body` in place of its own, and everything else carried over. */
function withBody(request: Request, body: Uint8Array<ArrayBuffer> | ReadableStream): Request {
  const rebuilt = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    signal: request.signal,
    body,
    duplex: 'half',
  } as RequestInit)
  carryPlatformProperties(request, rebuilt)
  return rebuilt
}

/**
 * The HTTP server attaches the peer address and its own handles to the
 * request object as plain properties, which a rebuilt Request does not have.
 * Rate limiting reads the peer address from there.
 */
const PLATFORM_PROPERTIES = ['ip', 'runtime', 'waitUntil'] as const

function carryPlatformProperties(from: Request, to: Request): void {
  for (const name of PLATFORM_PROPERTIES) {
    if (!(name in from)) continue
    Object.defineProperty(to, name, {
      enumerable: true,
      configurable: true,
      get: () => (from as unknown as Record<string, unknown>)[name],
    })
  }
}

/**
 * Run `handle` with the path's body limit applied, answering 413 when the
 * body is over it, whatever the handler made of its failed read.
 */
export async function withRequestBodyLimit(
  request: Request,
  handle: (request: Request) => Promise<Response>
): Promise<Response> {
  const limited = await limitRequestBody(request)
  if (limited instanceof Response) return refused(request, limited)
  let response: Response
  try {
    response = await handle(limited.request)
  } catch (error) {
    if (limited.exceeded()) return refused(request, payloadTooLargeResponse())
    throw error
  }
  return limited.exceeded() ? refused(request, payloadTooLargeResponse()) : response
}

/**
 * One line per refusal, so an operator can see which limit turned a request
 * away. It names the table row, not the request path, which can hold a token.
 */
function refused(request: Request, response: Response): Response {
  const rule = matchingRule(new URL(request.url).pathname)
  log.warn(
    {
      method: request.method,
      limit_path: rule?.path ?? 'default',
      max_bytes: rule?.maxBytes ?? DEFAULT_REQUEST_BODY_LIMIT,
    },
    'request body over the limit'
  )
  return response
}
