/**
 * AI Knowledge API Schema Registrations
 *
 * The documents (PDF and Word files) and snippets (short facts and Q&A)
 * Quackback AI answers from, and which assistants use each: the Agent, which
 * answers customers, and Copilot, which helps teammates.
 *
 * Reads need the read:feedback scope and either AI permission. A change needs
 * the write:feedback scope and the AI permission of every assistant the item
 * is on now and every assistant it is put on: ai.customer.manage for the
 * Agent, ai.teammate.manage for Copilot.
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  TypeIdSchema,
  createItemResponseSchema,
  createPaginatedResponseSchema,
  asSchema,
} from '../openapi'
import { TimestampSchema, ValidationErrorSchema } from './common'
import { errorResponses } from './errors'

const TAG = 'AI Knowledge'

const UnsupportedMediaTypeErrorSchema = z
  .object({
    error: z.object({
      code: z.literal('UNSUPPORTED_MEDIA_TYPE'),
      message: z.string(),
    }),
  })
  .meta({ description: 'The file type is not accepted' })

const READ_RULE =
  'Requires the read:feedback scope and the ai.customer.manage or ai.teammate.manage permission.'
const CHANGE_RULE =
  'Requires the write:feedback scope and the AI permission of every assistant the item is on now and every assistant it is put on: ai.customer.manage for the Agent, ai.teammate.manage for Copilot. A key without ai.customer.manage can never make or keep anything customer-facing.'

const AvailabilitySchema = z
  .object({
    agent: z.boolean().meta({ description: 'The Agent may use it to answer customers' }),
    copilot: z.boolean().meta({ description: 'Copilot may use it to help teammates' }),
  })
  .meta({ description: 'Which assistants may use it', example: { agent: true, copilot: true } })

const FailureReasonSchema = z.enum([
  'no_text',
  'password_protected',
  'too_large',
  'unsupported_type',
  'unreadable',
  'upload_incomplete',
])

const DocumentSchema = z.object({
  id: TypeIdSchema.meta({ example: 'assistant_document_01h455vb4pex5vsknk084sn02q' }),
  title: z.string().meta({ example: 'Refund policy' }),
  fileName: z.string().meta({ example: 'refund-policy.pdf' }),
  mimeType: z.string().meta({ example: 'application/pdf' }),
  status: z.enum(['processing', 'ready', 'failed']).meta({
    description: 'processing while the file is read, then ready, or failed',
  }),
  failureReason: FailureReasonSchema.nullable().meta({
    description: 'Why a failed document could not be read',
  }),
  failureMessage: z.string().nullable().meta({ example: 'Password-protected PDF' }),
  byteSize: z.number().nullable().meta({ example: 48213 }),
  pageCount: z.number().nullable().meta({ example: 12 }),
  availability: AvailabilitySchema,
  replacementFileName: z.string().nullable().meta({
    description:
      'A replacement file being read. The document keeps answering from its current file (fileName) until the new one is read; null when none waits',
    example: null,
  }),
  replacementFailure: z
    .object({
      reason: FailureReasonSchema,
      message: z.string().meta({ example: 'No text to read' }),
    })
    .nullable()
    .meta({
      description:
        'Why the last replacement file could not be read. The document still answers from its current file; replace the file again to retry. Null when the last replacement was read, or none was made',
      example: null,
    }),
  uploadedBy: z
    .object({ id: TypeIdSchema, name: z.string().nullable() })
    .nullable()
    .meta({ description: 'Who uploaded it; for an API upload, the key' }),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

const SnippetSchema = z.object({
  id: TypeIdSchema.meta({ example: 'assistant_snippet_01h455vb4pex5vsknk084sn02q' }),
  title: z.string().meta({ example: 'Refund window' }),
  content: z.string().meta({ example: 'Refunds are accepted within 30 days of purchase.' }),
  enabled: z.boolean().meta({ description: 'Off: no assistant uses it' }),
  availability: AvailabilitySchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
})

const fileNameParam = {
  name: 'fileName',
  in: 'query' as const,
  required: true,
  schema: { type: 'string' as const, maxLength: 255 },
  description: 'The file name, with its extension',
}

const uploadParams = [
  fileNameParam,
  {
    name: 'title',
    in: 'query' as const,
    required: false,
    schema: { type: 'string' as const, maxLength: 200 },
    description: 'Defaults to the file name',
  },
  {
    name: 'agent',
    in: 'query' as const,
    required: false,
    schema: { type: 'string' as const, enum: ['true', 'false'] },
    description:
      'With copilot: whether the Agent may use it. Omit both for every assistant the key manages.',
  },
  {
    name: 'copilot',
    in: 'query' as const,
    required: false,
    schema: { type: 'string' as const, enum: ['true', 'false'] },
    description: 'With agent: whether Copilot may use it',
  },
]

/** The request body of an upload: the file itself. */
const fileBody = {
  required: true,
  content: {
    'application/pdf': { schema: { type: 'string' as const, format: 'binary' } },
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': {
      schema: { type: 'string' as const, format: 'binary' },
    },
    'application/octet-stream': { schema: { type: 'string' as const, format: 'binary' } },
  },
}

const UpdateDocumentSchema = z
  .object({
    title: z.string().min(1).max(200).optional(),
    availability: AvailabilitySchema.optional(),
  })
  .meta({ description: 'Give a title, an availability, or both' })

const CreateSnippetSchema = z
  .object({
    title: z.string().min(1).max(120),
    content: z.string().min(1).max(2000),
    availability: AvailabilitySchema.optional().meta({
      description: 'Omitted: every assistant the key manages',
    }),
    enabled: z.boolean().optional().meta({ default: true }),
  })
  .meta({ description: 'Create snippet request body' })

const UpdateSnippetSchema = z
  .object({
    title: z.string().min(1).max(120).optional(),
    content: z.string().min(1).max(2000).optional(),
    availability: AvailabilitySchema.optional(),
    enabled: z.boolean().optional(),
  })
  .meta({ description: 'Update snippet request body' })

const pageParams = [
  {
    name: 'cursor',
    in: 'query' as const,
    required: false,
    schema: { type: 'string' as const },
    description: 'meta.pagination.cursor from the previous page',
  },
  {
    name: 'limit',
    in: 'query' as const,
    required: false,
    schema: { type: 'integer' as const, minimum: 1, maximum: 100, default: 20 },
    description: 'Items per page',
  },
]

const idParam = (name: string, description: string) => ({
  name,
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const },
  description,
})

const uploadRefusals = {
  413: {
    description: 'The file is over 50 MB',
    content: { 'application/json': { schema: ValidationErrorSchema } },
  },
  415: {
    description: 'The file is not a PDF or Word document',
    content: { 'application/json': { schema: UnsupportedMediaTypeErrorSchema } },
  },
}

// --- Documents --------------------------------------------------------------

registerPath('/ai/documents', {
  get: {
    tags: [TAG],
    summary: 'List knowledge documents',
    description: `The PDF and Word documents Quackback AI answers from, newest first, each with its status, failure reason and availability. ${READ_RULE}`,
    parameters: pageParams,
    responses: {
      200: {
        description: 'Knowledge documents',
        content: {
          'application/json': {
            schema: createPaginatedResponseSchema(DocumentSchema, 'Knowledge documents'),
          },
        },
      },
      ...errorResponses(400, 403),
    },
  },
  post: {
    tags: [TAG],
    summary: 'Upload a knowledge document',
    description: `Upload a PDF or Word document, up to 50 MB. Send the file itself as the request body, with its type as Content-Type (application/octet-stream is read by the file's first bytes), and the rest as query parameters. It is read in the background: the response is the new document with status processing; poll it until it is ready or failed. ${CHANGE_RULE}`,
    parameters: uploadParams,
    requestBody: fileBody,
    responses: {
      201: {
        description: 'Document uploaded and queued to be read',
        content: {
          'application/json': { schema: createItemResponseSchema(DocumentSchema, 'New document') },
        },
      },
      ...errorResponses(400, 403),
      ...uploadRefusals,
    },
  },
})

registerPath('/ai/documents/{documentId}', {
  get: {
    tags: [TAG],
    summary: 'Get a knowledge document',
    description: READ_RULE,
    parameters: [idParam('documentId', 'Document ID')],
    responses: {
      200: {
        description: 'The document',
        content: {
          'application/json': { schema: createItemResponseSchema(DocumentSchema, 'Document') },
        },
      },
      ...errorResponses(403, 404),
    },
  },
  patch: {
    tags: [TAG],
    summary: 'Rename a knowledge document or set its availability',
    description: CHANGE_RULE,
    parameters: [idParam('documentId', 'Document ID')],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(UpdateDocumentSchema) } },
    },
    responses: {
      200: {
        description: 'The updated document',
        content: {
          'application/json': { schema: createItemResponseSchema(DocumentSchema, 'Document') },
        },
      },
      ...errorResponses(400, 403, 404),
    },
  },
  delete: {
    tags: [TAG],
    summary: 'Delete a knowledge document',
    description: `The document leaves every assistant at once. ${CHANGE_RULE}`,
    parameters: [idParam('documentId', 'Document ID')],
    responses: {
      204: { description: 'Document deleted' },
      ...errorResponses(403, 404),
    },
  },
})

registerPath('/ai/documents/{documentId}/file', {
  put: {
    tags: [TAG],
    summary: "Replace a knowledge document's file",
    description: `Replace the file only, sent as the request body like an upload. The document keeps its id, title and availability (a title, agent or copilot parameter is refused: change those with PATCH). The new file is read in the background. A ready document keeps answering from its current file meanwhile: it stays ready with the new file in replacementFileName, then either takes the new file or keeps the current one and reports why in replacementFailure. A document that was still processing or failed is processing on the new file. ${CHANGE_RULE}`,
    parameters: [idParam('documentId', 'Document ID'), fileNameParam],
    requestBody: fileBody,
    responses: {
      200: {
        description: 'The document, reading its new file',
        content: {
          'application/json': { schema: createItemResponseSchema(DocumentSchema, 'Document') },
        },
      },
      ...errorResponses(400, 403, 404),
      ...uploadRefusals,
    },
  },
})

// --- Snippets ---------------------------------------------------------------

registerPath('/ai/snippets', {
  get: {
    tags: [TAG],
    summary: 'List knowledge snippets',
    description: `Every snippet, enabled or not, newest first, with its availability. ${READ_RULE}`,
    parameters: pageParams,
    responses: {
      200: {
        description: 'Knowledge snippets',
        content: {
          'application/json': {
            schema: createPaginatedResponseSchema(SnippetSchema, 'Knowledge snippets'),
          },
        },
      },
      ...errorResponses(400, 403),
    },
  },
  post: {
    tags: [TAG],
    summary: 'Create a knowledge snippet',
    description: CHANGE_RULE,
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(CreateSnippetSchema) } },
    },
    responses: {
      201: {
        description: 'Snippet created',
        content: {
          'application/json': { schema: createItemResponseSchema(SnippetSchema, 'New snippet') },
        },
      },
      ...errorResponses(400, 403),
    },
  },
})

registerPath('/ai/snippets/{snippetId}', {
  get: {
    tags: [TAG],
    summary: 'Get a knowledge snippet',
    description: READ_RULE,
    parameters: [idParam('snippetId', 'Snippet ID')],
    responses: {
      200: {
        description: 'The snippet',
        content: {
          'application/json': { schema: createItemResponseSchema(SnippetSchema, 'Snippet') },
        },
      },
      ...errorResponses(403, 404),
    },
  },
  patch: {
    tags: [TAG],
    summary: 'Update a knowledge snippet',
    description: CHANGE_RULE,
    parameters: [idParam('snippetId', 'Snippet ID')],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(UpdateSnippetSchema) } },
    },
    responses: {
      200: {
        description: 'The updated snippet',
        content: {
          'application/json': { schema: createItemResponseSchema(SnippetSchema, 'Snippet') },
        },
      },
      ...errorResponses(400, 403, 404),
    },
  },
  delete: {
    tags: [TAG],
    summary: 'Delete a knowledge snippet',
    description: CHANGE_RULE,
    parameters: [idParam('snippetId', 'Snippet ID')],
    responses: {
      204: { description: 'Snippet deleted' },
      ...errorResponses(403, 404),
    },
  },
})
