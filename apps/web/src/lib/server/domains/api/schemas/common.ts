/**
 * Common API Schemas
 *
 * Shared Zod schemas with OpenAPI extensions for the public API.
 * Uses .meta() method for OpenAPI metadata (provided by zod-openapi).
 */

import 'zod-openapi' // TypeScript type augmentation for .meta()
import { z } from 'zod'
import { MAX_MARKDOWN_LENGTH } from '@/lib/shared/markdown-length'
import { ERROR_REASON_PATTERN } from '../error-details'

// This checks the format only. The server also parses the principal TypeID.
export const PrincipalIdSchema = z
  .string()
  .length(36)
  .regex(/^principal_[0-7][0-9a-hjkmnp-tv-z]{25}$/)
  .meta({ description: 'Principal ID', example: 'principal_01h455vb4pex5vsknk084sn02q' })

export const replyIdempotencyKeyParam = {
  name: 'Idempotency-Key',
  in: 'header',
  required: false,
  schema: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[A-Za-z0-9._:-]+$' },
  description: 'Reuse this key when retrying the same reply.',
} as const

export const REPLY_IDEMPOTENCY_DESCRIPTION =
  'With Idempotency-Key, retries by the same principal on this thread return the saved reply ' +
  'with status 201 for 24 hours. Changing the text or files sends a new reply, even with the same key.'

/** For lists that page by position: without it, the page continues at the same place. */
export const strictOffsetParameter = {
  name: 'strictCursor',
  in: 'query',
  schema: { type: 'boolean', default: false },
  description:
    'Return 400 INVALID_CURSOR when the list changed before this page. By default the page continues at the same position, so an item can repeat or be missed.',
} as const

export const cursorListParameters = [
  {
    name: 'strictCursor',
    in: 'query',
    schema: { type: 'boolean', default: false },
    description:
      'Return 400 INVALID_CURSOR when a continuation cannot be resolved. By default an unknown ID restarts the list.',
  },
  {
    name: 'cursor',
    in: 'query',
    schema: { type: 'string' },
    description: 'Use meta.pagination.cursor from the last page with the same filters and sort.',
  },
  {
    name: 'limit',
    in: 'query',
    schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
    description: 'Items per page',
  },
] as const

/**
 * How an internal note @mentions a teammate, for the note endpoints' docs.
 * Kept in step with the MCP note tool's description.
 */
export const NOTE_MENTION_DESCRIPTION =
  'To @mention a teammate, write `[@ id="principal_..." label="Name"]` in `content`, with the ' +
  "teammate's principal id (from GET /principals). The teammate is notified as for a mention " +
  'written in the inbox, and the notice names the note author shown in the inbox. An id that ' +
  'is not a current teammate is kept as the plain text `@Name`.'

/** A body written as markdown, up to the longest a writer may send. */
export const MarkdownBodySchema = z.string().min(1).max(MAX_MARKDOWN_LENGTH)

// Timestamp schema
export const TimestampSchema = z.string().datetime().meta({
  description: 'ISO 8601 timestamp',
  example: '2024-01-15T10:30:00.000Z',
})

/** A person's language: the one they chose, and the one they were detected in. */
export const PersonLanguageSchema = z
  .object({
    language: z.string().nullable().meta({
      description:
        "The person's language, as a product language code: the one they chose (or that was set for them with PATCH /users/{principalId}), else the one last detected, else the one their sign-in provider gave, each skipped when the product does not have it. null when none is known. Emails use it when source is chosen or detected, and the workspace's default language otherwise.",
      example: 'de',
    }),
    source: z.enum(['chosen', 'detected', 'identity_provider']).nullable().meta({
      description:
        'Where language came from: chosen (by the person, or set for them), detected (their browser, the widget host page or your app at their latest sign-in or identify), or identity_provider (their sign-in provider). null when language is null.',
      example: 'chosen',
    }),
    chosen: z.string().nullable().meta({
      description:
        "The language tag the person chose, or null for Automatic. Usually one of the product languages, picked in Preferences or set with PATCH /users/{principalId}; a teammate's inbox translation setting can store another tag (such as eo).",
      example: 'de',
    }),
    detected: z.string().nullable().meta({
      description:
        "The language the person's browser, the widget's host page or your app last reported, or null.",
      example: 'fr',
    }),
  })
  .meta({ description: "The person's language" })

// Nullable timestamp
export const NullableTimestampSchema = z.string().datetime().nullable().meta({
  description: 'ISO 8601 timestamp or null',
  example: '2024-01-15T10:30:00.000Z',
})

// Hex color schema
export const HexColorSchema = z
  .string()
  .regex(/^#[0-9a-fA-F]{6}$/)
  .meta({
    description: 'Hex color code',
    example: '#3b82f6',
  })

// Slug schema, as returned. A stored slug can be longer than the limit on one
// a caller sends, because a suffix is added when the slug is already taken.
export const SlugSchema = z.string().min(1).meta({
  description: 'URL-friendly identifier',
  example: 'feature-requests',
})

// Pagination meta schema
export const PaginationMetaSchema = z
  .object({
    cursor: z.string().nullable().meta({
      description: 'Cursor for fetching next page (null if no more pages)',
    }),
    hasMore: z.boolean().meta({
      description: 'Whether there are more items to fetch',
    }),
  })
  .meta({
    description: 'Cursor-based pagination metadata',
  })

// Common error response schemas
export const ErrorDetailsSchema = z
  .looseObject({
    reason: z.string().regex(ERROR_REASON_PATTERN).optional().meta({
      description: 'Specific reason when the public error code covers several cases.',
    }),
    requiredScope: z
      .string()
      .optional()
      .meta({ description: 'API key scope required for this action.' }),
    requiredPermission: z
      .string()
      .optional()
      .meta({ description: 'Permission required for this action.' }),
  })
  .meta({ id: 'ErrorDetails' })

export const UnauthorizedErrorSchema = z
  .object({
    error: z.object({
      code: z.literal('UNAUTHORIZED'),
      message: z.string(),
    }),
  })
  .meta({
    description: 'Authentication required or invalid API key',
  })

export const NotFoundErrorSchema = z
  .object({
    error: z.object({
      code: z.literal('NOT_FOUND'),
      message: z.string(),
      details: ErrorDetailsSchema.optional(),
    }),
  })
  .meta({
    description: 'Resource not found',
  })

export const ValidationErrorSchema = z
  .object({
    error: z.object({
      code: z.enum(['VALIDATION_ERROR', 'BAD_REQUEST']).meta({
        description:
          'Either code means the request was rejected as invalid. Read message and details for the reason.',
      }),
      message: z.string(),
      details: ErrorDetailsSchema.optional(),
    }),
  })
  .meta({
    description: 'Request validation failed',
  })

/** 400 for the assign operations, including an unavailable or ineligible teammate. */
export const AssignValidationErrorSchema = z
  .object({
    error: z.object({
      code: z.enum(['VALIDATION_ERROR', 'BAD_REQUEST', 'INVALID_ASSIGNEE']).meta({
        description:
          'INVALID_ASSIGNEE means the selected person is not an active teammate with permission to view the assigned item. The other codes mean the request was rejected as invalid; read message and details for the reason.',
      }),
      message: z.string(),
      details: ErrorDetailsSchema.optional(),
    }),
  })
  .meta({
    description: 'Request validation failed, or the assignee cannot receive this assignment',
  })
