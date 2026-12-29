/**
 * Standard API Response Helpers
 *
 * Provides consistent response formatting for the public REST API.
 * All responses include security headers (X-Content-Type-Options, Cache-Control).
 */
import { InvalidTypeIdError } from '@quackback/ids'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'
import { logger } from '@/lib/server/logger'
import { getLogContext } from '@/lib/server/log-context'
import {
  DATABASE_UNAVAILABLE_RETRY_AFTER,
  noteIfDatabaseUnavailable,
} from '@/lib/server/database-unavailable'
import { DATABASE_UNAVAILABLE_MESSAGE } from '@/lib/shared/error-reference'
import { refusalDetails } from './error-details'
import { parseLimit } from './request'

const log = logger.child({ component: 'api' })

/** Security headers applied to all API responses. */
const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cache-Control': 'no-store, private',
}

/** Create a JSON Response with security headers. */
function jsonResponse(
  body: unknown,
  init?: { status?: number; headers?: Record<string, string> }
): Response {
  return new Response(JSON.stringify(body), {
    status: init?.status ?? 200,
    headers: {
      'Content-Type': 'application/json',
      ...SECURITY_HEADERS,
      ...init?.headers,
    },
  })
}

export interface PaginationMeta {
  cursor: string | null
  hasMore: boolean
  total?: number
  /** Article listings can page over keyword matches without a fixed ranking pool. */
  searchMode?: 'keyword'
}

export interface ApiSuccessResponse<T> {
  data: T
  meta?: {
    pagination?: PaginationMeta
  }
}

export interface ApiErrorResponse {
  error: {
    code: string
    message: string
    details?: Record<string, unknown>
    /** On a 5xx: the id that finds this request in the server logs. */
    requestId?: string
  }
}

/**
 * Create a successful JSON response
 */
export function successResponse<T>(
  data: T,
  options?: {
    status?: number
    pagination?: PaginationMeta
  }
): Response {
  const body: ApiSuccessResponse<T> = { data }

  if (options?.pagination) {
    body.meta = { pagination: options.pagination }
  }

  return jsonResponse(body, { status: options?.status ?? 200 })
}

/**
 * Create a successful response for created resources
 */
export function createdResponse<T>(data: T): Response {
  return successResponse(data, { status: 201 })
}

/**
 * Create a successful response with no content
 */
export function noContentResponse(): Response {
  return new Response(null, {
    status: 204,
    headers: SECURITY_HEADERS,
  })
}

/**
 * Create an error JSON response
 */
export function errorResponse(
  code: string,
  message: string,
  status: number,
  details?: Record<string, unknown>
): Response {
  // A 5xx says nothing about what went wrong, so it carries the request id (also
  // sent as the `x-request-id` header) for the caller to quote.
  const requestId = status >= 500 ? getLogContext()?.request_id : undefined
  const body: ApiErrorResponse = {
    error: {
      code,
      message,
      ...(details && { details }),
      ...(requestId && { requestId }),
    },
  }

  return jsonResponse(body, { status })
}

// Common error responses

export function badRequestResponse(message: string, details?: Record<string, unknown>): Response {
  return errorResponse('BAD_REQUEST', message, 400, details)
}

export function unauthorizedResponse(
  message = 'Authentication required',
  details?: Record<string, unknown>
): Response {
  return jsonResponse(
    { error: { code: 'UNAUTHORIZED', message, details } },
    { status: 401, headers: { 'WWW-Authenticate': 'Bearer realm="Quackback API"' } }
  )
}

export function forbiddenResponse(
  message = 'Access denied',
  details?: Record<string, unknown>
): Response {
  return errorResponse('FORBIDDEN', message, 403, details)
}

export function notFoundResponse(resource: string, details?: Record<string, unknown>): Response {
  return errorResponse('NOT_FOUND', `${resource} not found`, 404, details)
}

export function conflictResponse(message: string, details?: Record<string, unknown>): Response {
  return errorResponse('CONFLICT', message, 409, details)
}

export function validationErrorResponse(
  message: string,
  details?: Record<string, unknown>
): Response {
  return errorResponse('VALIDATION_ERROR', message, 400, details)
}

export function internalErrorResponse(message = 'Internal server error'): Response {
  return errorResponse('INTERNAL_ERROR', message, 500)
}

/**
 * 500 for the app's own routes (export, import, profile), whose pages read
 * `error` as a plain string. Same request id as the public envelope carries,
 * so a person quoting it can be matched to the log line.
 */
export function internalRouteErrorResponse(): Response {
  const requestId = getLogContext()?.request_id
  return Response.json(
    { error: 'Internal server error', ...(requestId && { requestId }) },
    { status: 500 }
  )
}

export function rateLimitedResponse(retryAfter: number): Response {
  return jsonResponse(
    { error: { code: 'RATE_LIMITED', message: 'Too many requests. Please try again later.' } },
    { status: 429, headers: { 'Retry-After': String(retryAfter) } }
  )
}

/**
 * 503 for a dependency that is briefly not there, such as the database while
 * it restarts. `Retry-After` gives the seconds to wait.
 */
export function serviceUnavailableResponse(retryAfter: number): Response {
  const response = errorResponse('SERVICE_UNAVAILABLE', DATABASE_UNAVAILABLE_MESSAGE, 503)
  response.headers.set('Retry-After', String(retryAfter))
  return response
}

// Map error codes to resource names for not found responses
const NOT_FOUND_RESOURCES: Record<string, string> = {
  NOT_FOUND: 'Resource',
  BOARD_NOT_FOUND: 'Board',
  POST_NOT_FOUND: 'Post',
  COMMENT_NOT_FOUND: 'Comment',
  TAG_NOT_FOUND: 'Tag',
  STATUS_NOT_FOUND: 'Status',
  MEMBER_NOT_FOUND: 'Member',
  USER_NOT_FOUND: 'User',
  ROADMAP_NOT_FOUND: 'Roadmap',
  CHANGELOG_NOT_FOUND: 'Changelog entry',
  CATEGORY_NOT_FOUND: 'Help center category',
  ARTICLE_NOT_FOUND: 'Help center article',
  API_KEY_NOT_FOUND: 'API key',
  SEGMENT_NOT_FOUND: 'Segment',
  WEBHOOK_NOT_FOUND: 'Webhook',
  PRINCIPAL_NOT_FOUND: 'User',
  STATUS_COMPONENT_NOT_FOUND: 'Status component',
  STATUS_GROUP_NOT_FOUND: 'Status component group',
  STATUS_INCIDENT_NOT_FOUND: 'Status incident',
  STATUS_TEMPLATE_NOT_FOUND: 'Status incident template',
  APPROVAL_NOT_FOUND: 'Approval',
  SETTINGS_AREA_NOT_FOUND: 'Settings area',
  SETTINGS_RECEIPT_NOT_FOUND: 'Settings receipt',
  TICKET_NOT_FOUND: 'Ticket',
  CONVERSATION_NOT_FOUND: 'Conversation',
}

/** A 404 message from a domain error the map above does not name: its own
 *  message, with "not found" added only when it does not already say so. */
function unmappedNotFoundMessage(message: string): string {
  return /\bnot found\b/i.test(message) ? message : `${message} not found`
}

/**
 * Whether the database refused a value as one it cannot hold: SQLSTATE class
 * 22 (data exception), such as a null character in text, a number outside its
 * column's range or a date out of range. The driver's error sits under the
 * query builder's, and sometimes under a service's own wrapper, so the cause
 * chain is searched a few levels deep.
 */
export function isUnstorableValueError(error: unknown): boolean {
  let current = error
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    const { code, severity } = current as { code?: unknown; severity?: unknown }
    if (typeof code === 'string' && typeof severity === 'string' && /^22[0-9A-Z]{3}$/.test(code)) {
      return true
    }
    current = (current as { cause?: unknown }).cause
  }
  return false
}

/**
 * Whether a value that is not an ID reached an ID column: the column refuses
 * it before any query is sent. Searched as deep as an unstorable value is.
 */
export function isMalformedIdError(error: unknown): boolean {
  let current = error
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth++) {
    if (current instanceof InvalidTypeIdError) return true
    current = (current as { cause?: unknown }).cause
  }
  return false
}

/**
 * Handle domain errors and convert to appropriate API responses
 */
export function handleDomainError(error: unknown): Response {
  // TierLimitError carries an upgrade-modal payload; route via toResponseBody().
  if (error instanceof TierLimitError) {
    return jsonResponse(error.toResponseBody(), { status: error.statusCode })
  }

  // RateLimitError next — retryAfter isn't accessible through the generic code-string path
  if (error && typeof error === 'object' && 'retryAfter' in error) {
    return rateLimitedResponse((error as { retryAfter: number }).retryAfter)
  }

  // The database is restarting: nothing the caller sent is wrong, and the same
  // request succeeds in a few seconds. Still logged at error.
  if (noteIfDatabaseUnavailable(error)) {
    log.error({ err: error }, 'database unavailable')
    return serviceUnavailableResponse(DATABASE_UNAVAILABLE_RETRY_AFTER)
  }

  // A value the database cannot hold is the caller's to correct. Logged, since
  // a schema that let it through is worth tightening.
  if (isUnstorableValueError(error)) {
    log.warn({ err: error }, 'request value refused by the database')
    return validationErrorResponse(
      'The request contains a value that cannot be stored, such as a null character or a number out of range'
    )
  }

  // The same for an ID no route checked: the caller's to correct, and logged
  // so the route can refuse it by name before it does any work.
  if (isMalformedIdError(error)) {
    log.warn({ err: error }, 'malformed id refused by an id column')
    return validationErrorResponse('The request contains a value that is not a valid ID')
  }

  if (error && typeof error === 'object' && 'code' in error) {
    const domainError = error as { code: string; message: string }

    const resourceName = NOT_FOUND_RESOURCES[domainError.code]
    if (resourceName) {
      return notFoundResponse(resourceName, refusalDetails(error, 'NOT_FOUND'))
    }

    switch (domainError.code) {
      case 'VALIDATION_ERROR': {
        const details =
          'cause' in domainError && domainError.cause && typeof domainError.cause === 'object'
            ? (domainError.cause as Record<string, unknown>)
            : undefined
        return validationErrorResponse(domainError.message, details)
      }

      case 'INVALID_CURSOR':
      case 'NOT_WATCHING':
      case 'LIMIT_UNKNOWN':
      case 'LIMIT_TOO_MANY':
      case 'LIMIT_READ_ONLY':
      case 'INVALID_OWNER':
      case 'NOT_A_VOTER':
      case 'INVALID_MERGE':
      case 'INVALID_WATCHER':
      case 'TRANSCRIPT_TOO_LARGE':
      case 'INVALID_ASSIGNEE':
      case 'PROVIDER_HAS_ACCOUNTS':
      case 'MAPPING_IDENTIFIER_ACK_REQUIRED':
      case 'MAPPING_ADMIN_ACK_REQUIRED':
      case 'MAPPING_UNSUPPORTED_STRIPPED':
      case 'INTEGRATION_TARGET_REQUIRED':
      case 'INVALID_IDP_CONFIG':
      case 'DOMAIN_NOT_VERIFIED':
      case 'SENDING_DOMAIN_ACTION_REFUSED':
      case 'EMAIL_SENDER_CHOICE_REFUSED':
      case 'ASSET_FILE_TYPE':
      case 'SVG_NOT_SAFE':
      case 'FILE_EXPIRED':
        return errorResponse(domainError.code, domainError.message, 400)

      case 'INVITE_EXPIRED':
      case 'SYNC_INVALID_MAPPING':
      case 'INTEGRATION_RECONNECT_REQUIRED':
      case 'INVALID_MERGE_TARGET':
        return errorResponse(
          domainError.code,
          domainError.message,
          'statusCode' in domainError && domainError.statusCode === 409 ? 409 : 400
        )
      case 'ALREADY_MERGED':
      case 'SUPPORT_DISABLED':
      case 'STALE_LIMITS':
      case 'LIMIT_INACTIVE':
      case 'STALE_REVIEW':
      case 'SYNC_ALREADY_ENABLED':
      case 'SYNC_USE_BOARD_RULES':
      case 'STATUS_SYNC_WEBHOOK_EXISTS':
      case 'INTEGRATION_NOT_ACTIVE':
      case 'SYNC_CHANGED':
      case 'INTEGRATION_RECONNECTED':
      case 'WEBHOOK_CHANGED':
      case 'LAST_SIGN_IN_METHOD':
      case 'ADDRESS_IN_USE':
      case 'EMAIL_DEFAULT_TEAM_MISSING':
      case 'MAPPING_CONFLICT':
      case 'PROVIDER_CHANGED':
      case 'VERIFY_RATE_LIMITED':
      case 'INVITE_HELD':
      // Clients can resume a running export and request another after expiry.
      case 'EXPORT_ACTIVE':
      case 'EXPORT_NOT_READY':
      case 'EXPORT_INVALID':
        return errorResponse(domainError.code, domainError.message, 409)
      case 'TICKET_TYPE_NOT_FOUND':
        return errorResponse(domainError.code, 'Ticket type not found', 404)
      case 'EXPORT_EXPIRED':
        return errorResponse(domainError.code, domainError.message, 404)
      case 'DUPLICATE_SLUG':
      case 'DUPLICATE_KEY':
      case 'DUPLICATE_NAME':
      case 'CONFLICT':
        return conflictResponse(domainError.message, refusalDetails(error, 'CONFLICT'))

      // Sign-in management clients can tell a grant ceiling from missing
      // recovery options without treating provider rejection as a retry.
      case 'VERIFIED_SENDER_REQUIRED':
      case 'GRANT_CEILING':
      case 'RECOVERY_CODES_REQUIRED':
        return errorResponse(
          domainError.code,
          domainError.message,
          403,
          refusalDetails(error, domainError.code)
        )
      case 'SSO_TEST_REQUIRED':
        return errorResponse(
          domainError.code,
          domainError.message,
          'statusCode' in domainError && domainError.statusCode === 400 ? 400 : 403
        )
      case 'FORBIDDEN':
      case 'UNAUTHORIZED':
        return forbiddenResponse(domainError.message, refusalDetails(error, 'FORBIDDEN'))

      case 'API_UNAUTHORIZED':
        return unauthorizedResponse(domainError.message, refusalDetails(error, 'UNAUTHORIZED'))

      default: {
        // Fall back to the error's own statusCode for any DomainException whose
        // code string wasn't explicitly listed above (e.g. custom ForbiddenError codes)
        if ('statusCode' in domainError) {
          const s = (domainError as { statusCode: number }).statusCode
          if (s === 413 && domainError.code === 'PAYLOAD_TOO_LARGE')
            return errorResponse(domainError.code, domainError.message, 413)
          if (s === 503 && domainError.code === 'SENDING_DOMAIN_ACTION_FAILED')
            return errorResponse(
              domainError.code,
              'Could not complete the sending domain action.',
              503
            )
          if (s === 503 && domainError.code === 'TEST_EMAIL_NOT_SENT')
            return errorResponse(domainError.code, 'Could not send the test email.', 503)
          if (s === 503 && domainError.code === 'STORAGE_NOT_CONFIGURED')
            return errorResponse(
              domainError.code,
              'Configure file storage before uploading assets.',
              503
            )
          if (s === 400)
            return validationErrorResponse(
              domainError.message,
              refusalDetails(error, 'VALIDATION_ERROR')
            )
          if (s === 403)
            return forbiddenResponse(domainError.message, refusalDetails(error, 'FORBIDDEN'))
          if (s === 404) {
            return errorResponse(
              'NOT_FOUND',
              unmappedNotFoundMessage(domainError.message),
              404,
              refusalDetails(error, 'NOT_FOUND')
            )
          }
          if (s === 409)
            return conflictResponse(domainError.message, refusalDetails(error, 'CONFLICT'))
          // Preconditions and locks keep their own codes: a client branches on them.
          if (s === 412 || s === 423 || s === 428) {
            const details =
              'cause' in domainError && domainError.cause && typeof domainError.cause === 'object'
                ? (domainError.cause as Record<string, unknown>)
                : undefined
            return errorResponse(domainError.code, domainError.message, s, details)
          }
        }
        log.error({ err: error }, 'unhandled domain error')
        return internalErrorResponse()
      }
    }
  }

  log.error({ err: error }, 'unexpected error')
  return internalErrorResponse()
}

/**
 * Parse pagination parameters from URL search params
 */
export function parsePaginationParams(url: URL): {
  cursor?: string
  limit: number
} {
  return { cursor: url.searchParams.get('cursor') ?? undefined, limit: parseLimit(url) }
}

/**
 * Cursor-Based Pagination
 *
 * Note: This implementation uses offset-based pagination internally, wrapped in
 * opaque cursors. While this provides a stable API, it has known limitations:
 *
 * - Offset pagination can be slow for large datasets (>100K rows)
 * - A boundary ID detects shifts at the previous page end. Other changes
 *   within a page can still affect a live list.
 *
 * For production scale, consider migrating to keyset pagination using a
 * (createdAt, id) tuple. This would require service layer changes but
 * maintains the same cursor API contract.
 */

/**
 * Carry the previous row ID when available. Older readers can still use offset.
 */
export function encodeCursor(offset: number, anchor?: string): string {
  return Buffer.from(JSON.stringify({ offset, anchor })).toString('base64url')
}

/**
 * Decode a cursor to get offset value
 * Returns 0 if cursor is invalid or not provided
 */
export function decodeCursor(cursor?: string): number {
  return decodeOffsetCursor(cursor).offset
}

export function decodeOffsetCursor(cursor?: string): { offset: number; anchor?: string } {
  if (!cursor) return { offset: 0 }
  try {
    const { offset, anchor } = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf-8'))
    if (!Number.isSafeInteger(offset) || offset < 1) return { offset: 0 }
    return typeof anchor === 'string' ? { offset, anchor } : { offset }
  } catch {
    return { offset: 0 }
  }
}
