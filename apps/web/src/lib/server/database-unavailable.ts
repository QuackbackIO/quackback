/**
 * The database is briefly not there: it is restarting, failing over or being
 * upgraded, and for a few seconds every statement fails.
 *
 * Nothing is wrong with the request or with this process, so the answer is
 * 503 with a short `Retry-After`, not 500: a client, a proxy or a load
 * balancer in front can then try again, and a person reads a plain sentence.
 * Nothing is retried here. A database that stays down keeps answering 503 and
 * keeps logging at error.
 *
 * A failed request can leave the framework by several routes (a route's own
 * error envelope, a rendered error page, an unhandled error), so the failure
 * is noted where it is caught and the status is corrected once, at the server
 * entry, on the response the framework finally produced.
 *
 * Server-only: imports node:async_hooks.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { DATABASE_UNAVAILABLE_MESSAGE } from '@/lib/shared/error-reference'

/** Seconds a client is asked to wait. A restart is over in about ten. */
export const DATABASE_UNAVAILABLE_RETRY_AFTER = 5

/** The refusal code a workspace's pool reports when its error carried none. */
export const DATABASE_UNAVAILABLE_CODE = 'database_unavailable'

/**
 * SQLSTATEs a server sends while it stops or starts: `admin_shutdown`,
 * `crash_shutdown` and `cannot_connect_now` ("the database system is starting
 * up", "is shutting down", "is in recovery mode").
 */
const SHUTDOWN_STATES = new Set(['57P01', '57P02', '57P03'])

/**
 * Class 08, connection exception, apart from 08P01. That one is a protocol
 * violation, which is a bug that waiting does not fix (a statement bound with
 * the wrong number of values, say). A connection pooler also uses it to say
 * it cannot reach the server behind it, and only that wording counts.
 */
const CONNECTION_EXCEPTION = /^08(?!P01)[0-9A-Z]{3}$/
const PROTOCOL_VIOLATION = '08P01'
const POOLER_CANNOT_REACH_SERVER = /cannot connect to server|server login has been failing/i

function isServerUnavailable(code: string, message: unknown): boolean {
  if (SHUTDOWN_STATES.has(code) || CONNECTION_EXCEPTION.test(code)) return true
  return (
    code === PROTOCOL_VIOLATION &&
    typeof message === 'string' &&
    POOLER_CANNOT_REACH_SERVER.test(message)
  )
}

/** The driver's own codes for a connection it lost or could not open. */
const DRIVER_CODES = new Set([
  'CONNECTION_CLOSED',
  'CONNECTION_ENDED',
  'CONNECTION_DESTROYED',
  'CONNECT_TIMEOUT',
])

/** A socket that was refused or cut. */
const SOCKET_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE'])

// The query builder words a failed statement this way; services quote it when
// they wrap it.
const FAILED_QUERY = /Failed query:/

/** Whether a bare error code, known to come from opening a database
 *  connection, says the database is not there. */
export function isDatabaseUnavailableCode(code: string): boolean {
  return (
    code === DATABASE_UNAVAILABLE_CODE ||
    SHUTDOWN_STATES.has(code) ||
    CONNECTION_EXCEPTION.test(code) ||
    DRIVER_CODES.has(code) ||
    SOCKET_CODES.has(code)
  )
}

/**
 * Whether an error says the database is briefly not there.
 *
 * The driver's error sits under the query builder's, and often under a
 * service's own wrapper, so the cause chain is searched a few levels deep.
 * A refused or cut socket counts only under a failed statement: the same code
 * from a call to someone else's server (a webhook, a monitor's probe) is not
 * the database.
 */
export function isDatabaseUnavailableError(error: unknown): boolean {
  let underFailedQuery = false
  let current = error
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth++) {
    const { code, severity, errno, name, message } = current as Record<string, unknown>
    if (name === 'DrizzleQueryError' || (typeof message === 'string' && FAILED_QUERY.test(message)))
      underFailedQuery = true
    if (typeof code === 'string') {
      // A server's error carries a severity beside its SQLSTATE.
      if (typeof severity === 'string' && isServerUnavailable(code, message)) return true
      // The driver sets `errno` to its own code; a system error's is a number.
      if (DRIVER_CODES.has(code) && errno === code) return true
      if (SOCKET_CODES.has(code) && underFailedQuery) return true
    }
    current = (current as { cause?: unknown }).cause
  }
  return false
}

interface Availability {
  unavailable: boolean
}

const storage = new AsyncLocalStorage<Availability>()

/**
 * Run a request's handling and report whether a database-unavailable failure
 * was noted anywhere inside it.
 */
export async function trackDatabaseAvailability<T>(
  handle: () => Promise<T>
): Promise<{ result: T; databaseUnavailable: boolean }> {
  const availability: Availability = { unavailable: false }
  const result = await storage.run(availability, handle)
  return { result, databaseUnavailable: availability.unavailable }
}

/**
 * Classify a caught error, and note it on the request when it says the
 * database is not there. Outside a tracked request it only classifies.
 */
export function noteIfDatabaseUnavailable(error: unknown): boolean {
  if (!isDatabaseUnavailableError(error)) return false
  const availability = storage.getStore()
  if (availability) availability.unavailable = true
  return true
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function unavailablePage(): string {
  const message = escapeHtml(DATABASE_UNAVAILABLE_MESSAGE)
  return (
    '<!doctype html><html lang="en"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<meta name="robots" content="noindex"><title>Back in a moment</title>' +
    '<style>body{font:16px/1.5 system-ui,sans-serif;color-scheme:light dark;display:grid;' +
    'place-items:center;min-height:100vh;margin:0;padding:24px;text-align:center}' +
    'h1{font-size:20px;margin:0 0 8px}p{margin:0;opacity:.75}</style></head>' +
    `<body><main><h1>Back in a moment</h1><p>${message}</p></main></body></html>`
  )
}

/**
 * The response for a request that failed because the database was not there.
 *
 * Only a 500 is changed: a request that noted the failure and still produced
 * an answer (a page that carried on without the part that failed) keeps it.
 * A rendered error page and a server function's serialized error keep their
 * body, which already carries the plain sentence, and change status only.
 * Anything else was an envelope nobody wrote for a person, and is replaced.
 */
export function asDatabaseUnavailable(request: Request, response: Response): Response {
  if (response.status !== 500) return response

  const headers = new Headers(response.headers)
  headers.set('retry-after', String(DATABASE_UNAVAILABLE_RETRY_AFTER))
  headers.set('cache-control', 'no-store')
  const init = { status: 503, headers }

  const contentType = headers.get('content-type') ?? ''
  if (contentType.includes('text/html') || headers.get('x-tss-serialized')) {
    return new Response(response.body, init)
  }

  void response.body?.cancel().catch(() => {})
  headers.delete('content-length')
  headers.delete('content-encoding')
  if ((request.headers.get('accept') ?? '').includes('text/html')) {
    headers.set('content-type', 'text/html; charset=utf-8')
    return new Response(unavailablePage(), init)
  }
  headers.set('content-type', 'application/json')
  const requestId = headers.get('x-request-id')
  return new Response(
    JSON.stringify({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: DATABASE_UNAVAILABLE_MESSAGE,
        ...(requestId ? { requestId } : {}),
      },
    }),
    init
  )
}
