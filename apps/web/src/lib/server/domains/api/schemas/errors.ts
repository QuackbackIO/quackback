/**
 * Shared error response schemas and a helper that builds the standard error
 * response map for an operation.
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  ErrorDetailsSchema,
  UnauthorizedErrorSchema,
  NotFoundErrorSchema,
  ValidationErrorSchema,
} from './common'

export const ForbiddenErrorSchema = z
  .object({
    error: z.object({
      code: z.string().meta({ example: 'FORBIDDEN' }),
      message: z.string(),
      details: ErrorDetailsSchema.optional(),
    }),
  })
  .meta({ description: 'The API key lacks the permission this operation requires' })

export const ConflictErrorSchema = z
  .object({
    error: z.object({
      code: z.literal('CONFLICT'),
      message: z.string(),
      details: ErrorDetailsSchema.optional(),
    }),
  })
  .meta({ description: 'The request conflicts with the current state of the resource' })

/** The server can reject a request before its route reads the body. */
export const RequestTooLargeSchema = z.object({
  code: z.literal('REQUEST_TOO_LARGE'),
  error: z.string(),
})

// TierLimitError returns a flat body. A locked custom role has no counts.
const tierLimit = z.object({
  error: z.literal('tier_limit_exceeded'),
  message: z.string(),
})
const countLimit = tierLimit.extend({
  current: z.number().int(),
  max: z.number().int(),
})
export const CustomRoleLockedErrorSchema = tierLimit.extend({ limit: z.literal('maxCustomRoles') })
export const CustomRoleLimitErrorSchema = countLimit.extend({ limit: z.literal('maxCustomRoles') })
export const PostLimitErrorSchema = countLimit.extend({ limit: z.literal('maxPosts') })
export const TeamInviteLimitErrorSchema = countLimit.extend({
  limit: z.literal('teamInvitesPerDay'),
  remaining: z.number().int(),
})
export const PortalInviteLimitErrorSchema = countLimit.extend({
  limit: z.literal('portalInvitesPerDay'),
})
export const SeatLimitErrorSchema = z
  .object({
    error: z.literal('tier_limit_exceeded'),
    limit: z.literal('maxTeamSeats'),
    message: z.string(),
    current: z.number().optional(),
    max: z.number().optional(),
    needed: z.number().meta({ description: 'Seats the request needs' }),
    free: z.number().meta({ description: 'Seats free on the plan' }),
  })
  .meta({ description: 'Seat limit error' })

export function limitResponse(schema: z.ZodType) {
  return {
    description: 'The workspace has reached a plan limit.',
    content: { 'application/json': { schema } },
  }
}

export function validationErrors(...codes: string[]) {
  const schema = ValidationErrorSchema.extend({
    error: ValidationErrorSchema.shape.error.extend({
      code: z.enum([...ValidationErrorSchema.shape.error.shape.code.options, ...codes]),
    }),
  })
  return {
    400: { description: 'Invalid request', content: { 'application/json': { schema } } },
  }
}

export function conflictErrors(...codes: string[]) {
  const schema = ConflictErrorSchema.extend({
    error: ConflictErrorSchema.shape.error.extend({ code: z.enum(['CONFLICT', ...codes]) }),
  })
  return {
    409: {
      description: 'Conflict with the current record',
      content: { 'application/json': { schema } },
    },
  }
}

export const PreconditionErrorSchema = z
  .object({
    error: z.object({
      code: z.string().meta({ example: 'REVISION_MISMATCH' }),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
    }),
  })
  .meta({
    description:
      'A precondition failed: the If-Match header is missing (428), stale (412), or a field is locked (423)',
  })

export const RateLimitedErrorSchema = z
  .object({
    error: z.object({
      code: z.literal('RATE_LIMITED'),
      message: z.string(),
    }),
  })
  .meta({ description: 'Too many requests; see the Retry-After header' })

const ERROR_RESPONSES = {
  400: { description: 'Validation error', schema: ValidationErrorSchema },
  401: { description: 'Unauthorized', schema: UnauthorizedErrorSchema },
  403: { description: 'Forbidden', schema: ForbiddenErrorSchema },
  404: { description: 'Not found', schema: NotFoundErrorSchema },
  409: { description: 'Conflict', schema: ConflictErrorSchema },
  412: { description: 'The If-Match revision is stale', schema: PreconditionErrorSchema },
  423: { description: 'A field in the patch is locked', schema: PreconditionErrorSchema },
  428: { description: 'If-Match is required', schema: PreconditionErrorSchema },
  429: {
    description: 'Rate limited. The Retry-After header gives the seconds to wait.',
    schema: RateLimitedErrorSchema,
  },
} as const

type ErrorStatus = keyof typeof ERROR_RESPONSES

/**
 * Standard error responses for an operation. Always includes 401 and 429, which
 * every authenticated route can return; pass the other statuses the route uses.
 */
export function errorResponses(...statuses: ErrorStatus[]) {
  const all = [...new Set<ErrorStatus>([...statuses, 401, 429])].sort((a, b) => a - b)
  return Object.fromEntries(
    all.map((status) => {
      const { description, schema } = ERROR_RESPONSES[status]
      return [status, { description, content: { 'application/json': { schema } } }]
    })
  )
}

/** The list endpoints accepting strictCursor distinguish a lost continuation. */
export const cursorListErrors = {
  ...errorResponses(403),
  400: {
    description: 'Invalid filter or pagination parameter. Restart the list on INVALID_CURSOR.',
    content: {
      'application/json': {
        schema: z.object({
          error: ValidationErrorSchema.shape.error.extend({
            code: z.enum(['VALIDATION_ERROR', 'BAD_REQUEST', 'INVALID_CURSOR']),
          }),
        }),
      },
    },
  },
}
