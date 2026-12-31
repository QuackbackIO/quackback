import { describe, it, expect } from 'vitest'
import { runWithLogContext } from '@/lib/server/log-context'
import { InvalidTypeIdError } from '@quackback/ids'
import {
  ForbiddenError,
  ValidationError,
  ConflictError,
  NotFoundError,
  ServiceUnavailableError,
  InternalError,
  UnauthorizedError,
  LockedError,
} from '@/lib/shared/errors'

// Type for error response body
type ErrorBody = { error: { code: string; message: string; details?: unknown } }
import {
  successResponse,
  createdResponse,
  noContentResponse,
  errorResponse,
  badRequestResponse,
  unauthorizedResponse,
  forbiddenResponse,
  notFoundResponse,
  conflictResponse,
  validationErrorResponse,
  internalErrorResponse,
  internalRouteErrorResponse,
  handleDomainError,
  isUnstorableValueError,
  parsePaginationParams,
  encodeCursor,
  decodeCursor,
} from '../responses'

describe('API Responses', () => {
  describe('successResponse', () => {
    it('should return 200 status with data wrapper', async () => {
      const response = successResponse({ id: 'test', name: 'Test' })
      expect(response.status).toBe(200)

      const body = (await response.json()) as ErrorBody
      expect(body).toEqual({ data: { id: 'test', name: 'Test' } })
    })

    it('should support custom status code', async () => {
      const response = successResponse({ id: 'test' }, { status: 202 })
      expect(response.status).toBe(202)
    })

    it('should include pagination metadata when provided', async () => {
      const response = successResponse([{ id: '1' }, { id: '2' }], {
        pagination: {
          cursor: 'next-cursor',
          hasMore: true,
          total: 100,
        },
      })

      const body = (await response.json()) as ErrorBody
      expect(body).toEqual({
        data: [{ id: '1' }, { id: '2' }],
        meta: {
          pagination: {
            cursor: 'next-cursor',
            hasMore: true,
            total: 100,
          },
        },
      })
    })

    it('should handle empty data', async () => {
      const response = successResponse([])
      const body = (await response.json()) as ErrorBody
      expect(body).toEqual({ data: [] })
    })

    it('should handle null data', async () => {
      const response = successResponse(null)
      const body = (await response.json()) as ErrorBody
      expect(body).toEqual({ data: null })
    })
  })

  describe('createdResponse', () => {
    it('should return 201 status', async () => {
      const response = createdResponse({ id: 'new-id' })
      expect(response.status).toBe(201)

      const body = (await response.json()) as ErrorBody
      expect(body).toEqual({ data: { id: 'new-id' } })
    })
  })

  describe('noContentResponse', () => {
    it('should return 204 status with no body', () => {
      const response = noContentResponse()
      expect(response.status).toBe(204)
      expect(response.body).toBeNull()
    })
  })

  describe('errorResponse', () => {
    it('should return error structure with code and message', async () => {
      const response = errorResponse('TEST_ERROR', 'Test error message', 400)
      expect(response.status).toBe(400)

      const body = (await response.json()) as ErrorBody
      expect(body).toEqual({
        error: {
          code: 'TEST_ERROR',
          message: 'Test error message',
        },
      })
    })

    it('should include details when provided', async () => {
      const response = errorResponse('VALIDATION_ERROR', 'Invalid input', 400, {
        field: 'email',
        reason: 'must be valid email',
      })

      const body = (await response.json()) as ErrorBody
      expect(body.error.details).toEqual({
        field: 'email',
        reason: 'must be valid email',
      })
    })
  })

  describe('badRequestResponse', () => {
    it('should return 400 with BAD_REQUEST code', async () => {
      const response = badRequestResponse('Invalid request')
      expect(response.status).toBe(400)

      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('BAD_REQUEST')
      expect(body.error.message).toBe('Invalid request')
    })
  })

  describe('unauthorizedResponse', () => {
    it('should return 401 with default message', async () => {
      const response = unauthorizedResponse()
      expect(response.status).toBe(401)

      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('UNAUTHORIZED')
      expect(body.error.message).toBe('Authentication required')
    })

    it('should accept custom message', async () => {
      const response = unauthorizedResponse('Token expired')
      const body = (await response.json()) as ErrorBody
      expect(body.error.message).toBe('Token expired')
    })
  })

  describe('forbiddenResponse', () => {
    it('should return 403 with FORBIDDEN code', async () => {
      const response = forbiddenResponse('Not allowed')
      expect(response.status).toBe(403)

      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('FORBIDDEN')
    })
  })

  describe('notFoundResponse', () => {
    it('should return 404 with NOT_FOUND code', async () => {
      const response = notFoundResponse('User')
      expect(response.status).toBe(404)

      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('NOT_FOUND')
      expect(body.error.message).toBe('User not found')
    })
  })

  describe('conflictResponse', () => {
    it('should return 409 with CONFLICT code', async () => {
      const response = conflictResponse('Resource already exists')
      expect(response.status).toBe(409)

      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('CONFLICT')
    })
  })

  describe('validationErrorResponse', () => {
    it('should return 400 with VALIDATION_ERROR code', async () => {
      const response = validationErrorResponse('Name is required')
      expect(response.status).toBe(400)

      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('VALIDATION_ERROR')
    })
  })

  describe('internalErrorResponse', () => {
    it('should return 500 with INTERNAL_ERROR code', async () => {
      const response = internalErrorResponse()
      expect(response.status).toBe(500)

      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('INTERNAL_ERROR')
    })
  })

  describe('request id on a 5xx', () => {
    it('carries the id of the request it was built in', async () => {
      const response = await runWithLogContext(
        { request_id: 'req-123', route: '/api/v1/posts' },
        () => Promise.resolve(internalErrorResponse())
      )
      expect((await response.json()).error).toEqual({
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        requestId: 'req-123',
      })
    })

    it('covers an error nobody planned for', async () => {
      const response = await runWithLogContext(
        { request_id: 'req-456', route: '/api/v1/posts' },
        () => Promise.resolve(handleDomainError(new Error('connect ECONNREFUSED 10.0.4.17:5432')))
      )
      const body = await response.json()
      expect(response.status).toBe(500)
      expect(body.error.requestId).toBe('req-456')
      expect(JSON.stringify(body)).not.toContain('ECONNREFUSED')
    })

    it("rides beside the plain string the app's own routes answer with", async () => {
      const response = await runWithLogContext(
        { request_id: 'req-321', route: '/api/export' },
        () => Promise.resolve(internalRouteErrorResponse())
      )
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({
        error: 'Internal server error',
        requestId: 'req-321',
      })
      expect(await internalRouteErrorResponse().json()).toEqual({
        error: 'Internal server error',
      })
    })

    it('is left off a 4xx, and off a 5xx built outside a request', async () => {
      const refusal = await runWithLogContext(
        { request_id: 'req-789', route: '/api/v1/posts' },
        () => Promise.resolve(notFoundResponse('Post'))
      )
      expect((await refusal.json()).error).not.toHaveProperty('requestId')
      expect((await internalErrorResponse().json()).error).not.toHaveProperty('requestId')
    })
  })

  describe('handleDomainError', () => {
    it.each([
      [
        new ValidationError('INVALID_SLUG', 'Invalid slug'),
        400,
        'VALIDATION_ERROR',
        'Invalid slug',
      ],
      [new ForbiddenError('UNAUTHORIZED', 'Team only'), 403, 'FORBIDDEN', 'Team only'],
      [new ForbiddenError('CANNOT_DELETE_DEFAULT', 'Default'), 403, 'FORBIDDEN', 'Default'],
      [new ForbiddenError('CANNOT_DELETE_IN_USE', 'In use'), 403, 'FORBIDDEN', 'In use'],
      [new NotFoundError('STATUS_NOT_FOUND', 'Private ID'), 404, 'NOT_FOUND', 'Status not found'],
      [new NotFoundError('TEAM_NOT_FOUND', 'Team'), 404, 'NOT_FOUND', 'Team not found'],
      [new ConflictError('DUPLICATE_SLUG', 'Taken'), 409, 'CONFLICT', 'Taken'],
      [new ConflictError('DUPLICATE_KEY', 'Taken'), 409, 'CONFLICT', 'Taken'],
      [new ConflictError('DUPLICATE_NAME', 'Taken'), 409, 'CONFLICT', 'Taken'],
      [new ConflictError('LAST_TEAM', 'Last team'), 409, 'CONFLICT', 'Last team'],
    ] as const)(
      'keeps the public status and body for %s and adds only its reason',
      async (error, status, code, message) => {
        const response = handleDomainError(error)
        expect(response.status).toBe(status)
        expect(await response.json()).toEqual({
          error: { code, message, details: { reason: error.code } },
        })
      }
    )

    it.each([
      new ValidationError('INVALID_CURSOR', 'Restart'),
      new ValidationError('VALIDATION_ERROR', 'Invalid', { field: 'name', reason: 'INVALID_NAME' }),
      new LockedError('FIELD_LOCKED', 'Locked', { fields: ['name'] }),
      new ConflictError('CONFLICT', 'Conflict'),
      new ForbiddenError('FORBIDDEN', "Requires the 'status.manage' permission", { secret: true }),
    ])('leaves an already published code and its details intact for %s', async (error) => {
      const response = handleDomainError(error)
      expect(response.status).toBe(error.statusCode)
      const details = error instanceof ForbiddenError ? undefined : error.cause
      expect(await response.text()).toBe(
        JSON.stringify({ error: { code: error.code, message: error.message, details } })
      )
    })

    it.each(['', 'lowercase', 'BAD-CODE', 'WITH SPACE', 'BAD\n', 'A'.repeat(65)])(
      'drops malformed reasons %j',
      async (code) => {
        expect(await handleDomainError(new ValidationError(code, 'Invalid')).json()).toEqual({
          error: { code: 'VALIDATION_ERROR', message: 'Invalid' },
        })
      }
    )

    it('accepts a 64 character code and never forwards its cause', async () => {
      const code = 'A_12'.repeat(16)
      const response = handleDomainError(new ConflictError(code, 'Taken', { secret: 'internal' }))
      expect((await response.json()).error.details).toEqual({ reason: code })
    })

    it.each([
      new NotFoundError('COMMENT_NOT_FOUND', 'Comment not found'),
      new NotFoundError('POST_NOT_FOUND', 'Post not found'),
      new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found'),
      new NotFoundError('VIEW_NOT_FOUND', 'View not found'),
      new NotFoundError('IMPORT_NOT_FOUND', 'Review unavailable'),
      new InternalError('PRINCIPAL_NOT_FOUND', 'Missing key principal'),
      new ForbiddenError('PRIVATE_COMMENT_FORBIDDEN', 'Private'),
      new InternalError('DATABASE_ERROR', 'Private'),
      Object.assign(new Error('Unexpected'), { code: 'NETWORK_ERROR', statusCode: 400 }),
    ])('does not expose a hidden record or unexpected failure for %s', async (error) => {
      expect((await handleDomainError(error).json()).error).not.toHaveProperty('details')
    })

    it.each([
      [new ConflictError('EXPORT_ACTIVE', 'Resume the existing export.'), 409],
      [new NotFoundError('EXPORT_EXPIRED', 'Start a new export.'), 404],
      [new ConflictError('INVALID_MERGE_TARGET', 'The target changed.'), 409],
      [new ValidationError('INVALID_MERGE_TARGET', 'Pick another target.'), 400],
      [new ValidationError('SSO_TEST_REQUIRED', 'Test the connection.'), 400],
      [new ForbiddenError('SSO_TEST_REQUIRED', 'Test the connection.'), 403],
      [new ForbiddenError('GRANT_CEILING', 'Choose a different role.'), 403],
      [new ConflictError('STALE_REVIEW', 'Review again.'), 409],
    ] as const)('keeps the typed code for %s and HTTP %i', async (error, status) => {
      const response = handleDomainError(error)
      expect(response.status).toBe(status)
      expect((await response.json()).error).toMatchObject({
        code: error.code,
        message: error.message,
      })
    })

    const responses = [
      {
        status: 400,
        codes: [
          'INVALID_CURSOR',
          'NOT_WATCHING',
          'LIMIT_UNKNOWN',
          'LIMIT_TOO_MANY',
          'LIMIT_READ_ONLY',
          'INVALID_OWNER',
          'NOT_A_VOTER',
          'INVALID_MERGE',
          'INVALID_WATCHER',
          'TRANSCRIPT_TOO_LARGE',
          'INVALID_ASSIGNEE',
          'PROVIDER_HAS_ACCOUNTS',
          'MAPPING_IDENTIFIER_ACK_REQUIRED',
          'MAPPING_ADMIN_ACK_REQUIRED',
          'MAPPING_UNSUPPORTED_STRIPPED',
          'INTEGRATION_TARGET_REQUIRED',
          'SYNC_INVALID_MAPPING',
          'INTEGRATION_RECONNECT_REQUIRED',
          'INVALID_IDP_CONFIG',
          'ASSET_FILE_TYPE',
          'SVG_NOT_SAFE',
          'FILE_EXPIRED',
        ],
      },
      {
        status: 403,
        codes: ['VERIFIED_SENDER_REQUIRED', 'GRANT_CEILING', 'RECOVERY_CODES_REQUIRED'],
      },
      { status: 404, codes: ['EXPORT_EXPIRED'] },
      {
        status: 409,
        codes: [
          'ALREADY_MERGED',
          'SUPPORT_DISABLED',
          'STALE_LIMITS',
          'LIMIT_INACTIVE',
          'STALE_REVIEW',
          'SYNC_INVALID_MAPPING',
          'INTEGRATION_RECONNECT_REQUIRED',
          'SYNC_ALREADY_ENABLED',
          'SYNC_USE_BOARD_RULES',
          'STATUS_SYNC_WEBHOOK_EXISTS',
          'INTEGRATION_NOT_ACTIVE',
          'SYNC_CHANGED',
          'INTEGRATION_RECONNECTED',
          'WEBHOOK_CHANGED',
          'LAST_SIGN_IN_METHOD',
          'MAPPING_CONFLICT',
          'PROVIDER_CHANGED',
          'VERIFY_RATE_LIMITED',
          'EXPORT_ACTIVE',
          'EXPORT_NOT_READY',
          'EXPORT_INVALID',
        ],
      },
      { status: 413, codes: ['PAYLOAD_TOO_LARGE'] },
    ]

    it.each(responses.flatMap(({ status, codes }) => codes.map((code) => ({ code, status }))))(
      'preserves $code and HTTP $status for API clients',
      async ({ code, status }) => {
        const message = 'Action required.'
        const response = handleDomainError({ code, message, statusCode: status })
        expect(response.status).toBe(status)
        expect((await response.json()).error).toMatchObject({ code, message })
      }
    )

    it('offers a stable storage action without returning provider details', async () => {
      const response = handleDomainError(
        new ServiceUnavailableError('STORAGE_NOT_CONFIGURED', 'provider diagnostic')
      )
      expect(response.status).toBe(503)
      expect((await response.json()).error).toMatchObject({
        code: 'STORAGE_NOT_CONFIGURED',
        message: 'Configure file storage before uploading assets.',
      })
    })

    it('preserves the code that tells clients to restart pagination', async () => {
      const response = handleDomainError(new ValidationError('INVALID_CURSOR', 'Restart the list.'))
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe('INVALID_CURSOR')
    })

    it('does not return provider diagnostics when a test email cannot be sent', async () => {
      const response = handleDomainError(
        new ServiceUnavailableError('TEST_EMAIL_NOT_SENT', 'provider diagnostic')
      )
      expect(response.status).toBe(503)
      const body = await response.json()
      expect(body.error.message).toBe('Could not send the test email.')
      expect(JSON.stringify(body)).not.toContain('provider diagnostic')
    })

    describe('while the database is restarting', () => {
      const failedQuery = (cause: unknown) =>
        Object.assign(new Error('Failed query: select 1'), { name: 'DrizzleQueryError', cause })

      it.each([
        [
          'a refused connection',
          failedQuery(
            Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:5432'), {
              code: 'ECONNREFUSED',
              errno: -111,
              syscall: 'connect',
            })
          ),
        ],
        [
          'a server that is starting up',
          failedQuery(
            Object.assign(new Error('the database system is starting up'), {
              name: 'PostgresError',
              code: '57P03',
              severity: 'FATAL',
            })
          ),
        ],
      ])('answers 503 with Retry-After for %s', async (_label, error) => {
        const response = runWithLogContext({ request_id: 'req-9' }, () => handleDomainError(error))
        expect(response.status).toBe(503)
        expect(response.headers.get('Retry-After')).toBe('5')
        expect(response.headers.get('Cache-Control')).toBe('no-store, private')
        const body = (await response.json()) as ErrorBody & { error: { requestId?: string } }
        expect(body.error.code).toBe('SERVICE_UNAVAILABLE')
        expect(body.error.message).toBe(
          'The service is briefly unavailable. Please try again in a moment.'
        )
        expect(body.error.requestId).toBe('req-9')
        expect(JSON.stringify(body)).not.toContain('Failed query')
      })

      it('still answers 500 for a statement that failed for another reason', () => {
        const error = failedQuery(
          Object.assign(new Error('relation "nope" does not exist'), {
            name: 'PostgresError',
            code: '42P01',
            severity: 'ERROR',
          })
        )
        expect(handleDomainError(error).status).toBe(500)
      })
    })

    it('should handle NOT_FOUND errors', async () => {
      const error = { code: 'NOT_FOUND', message: 'Post not found' }
      const response = handleDomainError(error)

      expect(response.status).toBe(404)
    })

    it('should handle POST_NOT_FOUND errors', async () => {
      const error = { code: 'POST_NOT_FOUND', message: 'Post not found' }
      const response = handleDomainError(error)

      expect(response.status).toBe(404)
    })

    it('names a missing tag "Tag", not the internal model name', async () => {
      const response = handleDomainError({ code: 'TAG_NOT_FOUND', message: 'x' })

      expect(response.status).toBe(404)
      expect(((await response.json()) as ErrorBody).error.message).toBe('Tag not found')
    })

    it('answers a value the database cannot hold with 400, at any depth of the cause chain', async () => {
      // The shape the driver raises: SQLSTATE in `code`, with a severity.
      const nullCharacter = Object.assign(new Error('invalid byte sequence for encoding "UTF8"'), {
        code: '22021',
        severity: 'ERROR',
      })
      const outOfRange = Object.assign(new Error('integer out of range'), {
        code: '22003',
        severity: 'ERROR',
      })
      const wrapped = new Error('Failed query: insert into "post_tags"', { cause: nullCharacter })
      const twiceWrapped = Object.assign(new Error('Failed to list'), {
        code: 'DATABASE_ERROR',
        cause: new Error('Failed query: select', { cause: outOfRange }),
      })

      for (const error of [nullCharacter, wrapped, twiceWrapped]) {
        const response = handleDomainError(error)
        expect(response.status).toBe(400)
        const body = (await response.json()) as ErrorBody
        expect(body.error.code).toBe('VALIDATION_ERROR')
        expect(body.error.message).toMatch(/cannot be stored/)
        // Nothing of the query or the database's own message reaches the caller.
        expect(JSON.stringify(body)).not.toMatch(/insert into|select|UTF8|integer/)
      }
    })

    it('keeps other database errors and look-alike codes as a 500', async () => {
      const uniqueViolation = Object.assign(new Error('duplicate key'), {
        code: '23505',
        severity: 'ERROR',
      })
      const wrapped = new Error('Failed query: insert', { cause: uniqueViolation })
      // A class 22 code with no severity is not the driver's error.
      const lookAlike = { code: '22021', message: 'not from the database' }

      expect(isUnstorableValueError(wrapped)).toBe(false)
      expect(isUnstorableValueError(lookAlike)).toBe(false)
      expect(handleDomainError(wrapped).status).toBe(500)
      expect(handleDomainError(lookAlike).status).toBe(500)
    })

    it('answers a malformed id that reached an id column with 400, at any depth of the cause chain', async () => {
      const malformed = new InvalidTypeIdError(new Error('Suffix should have 26 characters, got 0'))
      const wrapped = Object.assign(new Error('Failed to update'), {
        code: 'DATABASE_ERROR',
        cause: new Error('Failed query: update', { cause: malformed }),
      })

      for (const error of [malformed, wrapped]) {
        const response = handleDomainError(error)
        expect(response.status).toBe(400)
        const body = (await response.json()) as ErrorBody
        expect(body.error.code).toBe('VALIDATION_ERROR')
        expect(body.error.message).toMatch(/not a valid ID/)
        expect(JSON.stringify(body)).not.toMatch(/Suffix|update/)
      }
    })

    it('keeps an error that only resembles a malformed id as a 500', () => {
      const lookAlike = Object.assign(new Error('Value is not a valid ID'), {
        name: 'InvalidTypeIdError',
      })
      expect(handleDomainError(lookAlike).status).toBe(500)
    })

    it('should handle VALIDATION_ERROR', async () => {
      const error = { code: 'VALIDATION_ERROR', message: 'Name is required' }
      const response = handleDomainError(error)

      expect(response.status).toBe(400)
      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('VALIDATION_ERROR')
    })

    it('should propagate VALIDATION_ERROR cause as details', async () => {
      const error = {
        code: 'VALIDATION_ERROR',
        message: 'One or more user attributes are invalid',
        cause: { invalidAttributes: [{ key: 'mrr', reason: 'not a number' }] },
      }
      const response = handleDomainError(error)

      expect(response.status).toBe(400)
      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('VALIDATION_ERROR')
      expect(body.error.details).toEqual({
        invalidAttributes: [{ key: 'mrr', reason: 'not a number' }],
      })
    })

    it('should handle DUPLICATE_SLUG as conflict', async () => {
      const error = { code: 'DUPLICATE_SLUG', message: 'Slug already exists' }
      const response = handleDomainError(error)

      expect(response.status).toBe(409)
    })

    it('should handle DUPLICATE_KEY as conflict', async () => {
      const error = { code: 'DUPLICATE_KEY', message: 'Key already exists' }
      const response = handleDomainError(error)

      expect(response.status).toBe(409)
      const body = (await response.json()) as ErrorBody
      expect(body.error.code).toBe('CONFLICT')
    })

    it('should handle FORBIDDEN errors', async () => {
      const error = { code: 'FORBIDDEN', message: 'Access denied' }
      const response = handleDomainError(error)

      expect(response.status).toBe(403)
    })

    // Missing NOT_FOUND_RESOURCES entries
    it('should handle WEBHOOK_NOT_FOUND as 404', () => {
      expect(handleDomainError({ code: 'WEBHOOK_NOT_FOUND', message: 'x' }).status).toBe(404)
    })

    it('should handle PRINCIPAL_NOT_FOUND as 404', () => {
      expect(handleDomainError({ code: 'PRINCIPAL_NOT_FOUND', message: 'x' }).status).toBe(404)
    })

    // Missing conflict case
    it('should handle DUPLICATE_NAME as 409', () => {
      expect(handleDomainError({ code: 'DUPLICATE_NAME', message: 'x' }).status).toBe(409)
    })

    it('identifies a held invitation so callers can wait for automatic delivery', async () => {
      const response = handleDomainError(new ConflictError('INVITE_HELD', 'Waiting to send'))
      expect(response.status).toBe(409)
      const body = (await response.json()) as ErrorBody
      expect(body.error).toEqual({ code: 'INVITE_HELD', message: 'Waiting to send' })
    })

    it.each([
      [new ConflictError('INVITE_EXPIRED', 'Expired held invitation'), 409],
      [new ValidationError('INVITE_EXPIRED', 'Expired pending invitation'), 400],
    ] as const)('preserves the expiry reason and HTTP status for %s', async (error, status) => {
      const response = handleDomainError(error)
      expect(response.status).toBe(status)
      const body = (await response.json()) as ErrorBody
      expect(body.error).toEqual({ code: 'INVITE_EXPIRED', message: error.message })
    })

    // DomainException statusCode fallback for custom codes
    it('should use statusCode fallback for ForbiddenError with custom code', () => {
      const err = new ForbiddenError('EDIT_NOT_ALLOWED', 'Post is deleted')
      expect(handleDomainError(err).status).toBe(403)
    })

    it('should use statusCode fallback for ValidationError with custom code', () => {
      const err = new ValidationError('INVALID_MERGE', 'Cannot merge into itself')
      expect(handleDomainError(err).status).toBe(400)
    })

    it('should use statusCode fallback for ConflictError with custom code', () => {
      const err = new ConflictError('DUPLICATE_NAME', 'PostTag name already exists')
      expect(handleDomainError(err).status).toBe(409)
    })

    it('should use statusCode fallback for NotFoundError with unmapped code', () => {
      const err = new NotFoundError('WIDGET_NOT_FOUND', 'Widget not found')
      expect(handleDomainError(err).status).toBe(404)
    })

    it.each([
      ['TICKET_NOT_FOUND', 'Ticket ticket_123 not found', 'Ticket not found'],
      ['CONVERSATION_NOT_FOUND', 'Conversation not found', 'Conversation not found'],
    ])('should name the resource once for %s', async (code, message, expected) => {
      const response = handleDomainError(new NotFoundError(code, message))
      expect(response.status).toBe(404)
      const body = (await response.json()) as ErrorBody
      expect(body.error).toEqual({ code: 'NOT_FOUND', message: expected })
    })

    it('should not say not found twice for an unmapped code whose message already says it', async () => {
      const response = handleDomainError(new NotFoundError('WIDGET_NOT_FOUND', 'Widget not found'))
      const body = (await response.json()) as ErrorBody
      expect(body.error.message).toBe('Widget not found')
    })

    it('should still name a bare resource in an unmapped not-found message', async () => {
      const response = handleDomainError(new NotFoundError('WIDGET_NOT_FOUND', 'Widget'))
      const body = (await response.json()) as ErrorBody
      expect(body.error.message).toBe('Widget not found')
    })

    it('challenges an invalid key without repeating the authentication error as a reason', async () => {
      const response = handleDomainError(new UnauthorizedError('Invalid key'))
      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).not.toBeNull()
      expect(await response.json()).toEqual({
        error: { code: 'UNAUTHORIZED', message: 'Invalid key' },
      })
    })

    it('should return 500 for unknown errors', async () => {
      const error = { code: 'UNKNOWN_ERROR', message: 'Something went wrong' }
      const response = handleDomainError(error)

      expect(response.status).toBe(500)
    })

    it('should return 500 for non-object errors', async () => {
      const response = handleDomainError('string error')
      expect(response.status).toBe(500)
    })

    it('should return 500 for null errors', async () => {
      const response = handleDomainError(null)
      expect(response.status).toBe(500)
    })
  })

  describe('parsePaginationParams', () => {
    it('should parse cursor and limit from URL', () => {
      const url = new URL('https://example.com/api?cursor=abc123&limit=50')
      const result = parsePaginationParams(url)

      expect(result).toEqual({
        cursor: 'abc123',
        limit: 50,
      })
    })

    it('should use default limit when not provided', () => {
      const url = new URL('https://example.com/api')
      const result = parsePaginationParams(url)

      expect(result.limit).toBe(20)
      expect(result.cursor).toBeUndefined()
    })

    it('should cap limit at 100', () => {
      const url = new URL('https://example.com/api?limit=500')
      const result = parsePaginationParams(url)

      expect(result.limit).toBe(100)
    })

    it.each(['0', '-5', 'invalid'])('refuses limit=%s as a ValidationError', (limit) => {
      const url = new URL(`https://example.com/api?limit=${limit}`)
      expect(() => parsePaginationParams(url)).toThrow('limit must be a whole number of 1 or more')
    })
  })

  describe('encodeCursor / decodeCursor', () => {
    it('should round-trip an offset value', () => {
      const cursor = encodeCursor(40)
      const offset = decodeCursor(cursor)
      expect(offset).toBe(40)
    })

    it('should encode offset 0', () => {
      const cursor = encodeCursor(0)
      const offset = decodeCursor(cursor)
      expect(offset).toBe(0)
    })

    it('should return 0 for undefined cursor', () => {
      expect(decodeCursor(undefined)).toBe(0)
    })

    it('should return 0 for empty string cursor', () => {
      expect(decodeCursor('')).toBe(0)
    })

    it('should return 0 for invalid base64', () => {
      expect(decodeCursor('not-valid-base64!!!')).toBe(0)
    })

    it('should return 0 for valid base64 but invalid JSON', () => {
      const invalid = Buffer.from('not-json').toString('base64url')
      expect(decodeCursor(invalid)).toBe(0)
    })

    it('should return 0 for negative offset in cursor', () => {
      const cursor = Buffer.from(JSON.stringify({ offset: -5 })).toString('base64url')
      expect(decodeCursor(cursor)).toBe(0)
    })

    it('should handle large offset values', () => {
      const cursor = encodeCursor(999999)
      expect(decodeCursor(cursor)).toBe(999999)
    })
  })
})
