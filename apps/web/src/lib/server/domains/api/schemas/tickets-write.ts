/**
 * Tickets API Schema Registrations — write routes (support platform §4.2)
 *
 * Split out of ./tickets.ts to stay under the max-lines lint threshold.
 * Read schemas/constants (TicketSchema, TicketMessageSchema, TICKET_TYPES,
 * TICKET_PRIORITIES) are exported from ./tickets and imported here.
 */
import 'zod-openapi'
import { z } from 'zod'
import {
  registerPath,
  TypeIdSchema,
  createItemResponseSchema,
  createRequestBodySchema,
  asSchema,
} from '../openapi'
import {
  UnauthorizedErrorSchema,
  NotFoundErrorSchema,
  ValidationErrorSchema,
  AssignValidationErrorSchema,
  NOTE_MENTION_DESCRIPTION,
  replyIdempotencyKeyParam,
  REPLY_IDEMPOTENCY_DESCRIPTION,
} from './common'
import { TICKET_TYPES, TICKET_PRIORITIES, TicketSchema, TicketMessageSchema } from './tickets'
import { errorResponses, validationErrors } from './errors'

// Attachment ref accepted on a write: a stored file by id (upload it first
// with POST /files, then attach the fileId it returns — url/name/contentType/
// size are rebuilt from the stored file and do not need to be repeated here),
// or a legacy trusted URL (url + size, no fileId). The service re-validates
// either shape.
const TicketWriteAttachmentSchema = z.object({
  fileId: z.string().optional().meta({
    description: 'Id returned by POST /files',
    example: 'file_01h455vb4pex5vsknk084sn02q',
  }),
  url: z.string().optional().meta({
    description: 'A trusted, already-stored URL; only used when fileId is omitted',
  }),
  name: z.string().optional().meta({ example: 'screenshot.png' }),
  contentType: z.string().optional().meta({ example: 'image/png' }),
  size: z
    .number()
    .optional()
    .meta({ description: 'Size in bytes; required only when fileId is omitted', example: 48213 }),
})

// Request bodies for the ticket write routes.
const CreateTicketBodySchema = createRequestBodySchema({
  // Optional: derivable from ticketTypeId (a mismatch is rejected); 'customer'
  // stands when neither is given.
  type: z
    .enum(TICKET_TYPES)
    .optional()
    .meta({ description: 'Ticket object type', example: 'customer' }),
  ticketTypeId: z.string().optional().meta({
    description: 'Registry ticket-type ID — its category becomes the ticket type',
    example: 'ticket_type_01h455vb4pex5vsknk084sn02q',
  }),
  title: z.string().min(1).max(300).meta({ example: 'Cannot log in' }),
  description: z
    .string()
    .max(4000)
    .optional()
    .meta({ description: 'Opening message as markdown', example: 'Steps to reproduce…' }),
  priority: z.enum(TICKET_PRIORITIES).optional().meta({ example: 'high' }),
  requesterPrincipalId: z.string().optional().meta({ description: 'Requester principal ID' }),
  companyId: z.string().optional().meta({ description: 'Associated company ID' }),
  attachments: z.array(TicketWriteAttachmentSchema).optional(),
  dueAt: z
    .string()
    .datetime({ offset: true })
    .optional()
    .meta({
      description:
        'Shared due date as an ISO 8601 instant with a Z or offset. Allowed from a year ago to ' +
        'five years ahead.',
      example: '2026-11-03T17:00:00Z',
    }),
})

const TicketMessageBodySchema = createRequestBodySchema({
  content: z.string().min(1).max(4000).meta({ description: 'Message body as markdown' }),
  attachments: z.array(TicketWriteAttachmentSchema).optional(),
})

const TicketStatusBodySchema = createRequestBodySchema({
  statusId: TypeIdSchema.meta({
    description: 'Target ticket status id (see GET /ticket-statuses)',
  }),
})

const TicketAssignBodySchema = createRequestBodySchema({
  assigneePrincipalId: z
    .string()
    .nullable()
    .optional()
    .meta({ description: 'Teammate principal id; null clears, omit to leave unchanged' }),
  assigneeTeamId: z
    .string()
    .nullable()
    .optional()
    .meta({ description: 'Team id; null clears, omit to leave unchanged' }),
})

const TicketPriorityBodySchema = createRequestBodySchema({
  priority: z.enum(TICKET_PRIORITIES).meta({ example: 'high' }),
})

const TicketDueBodySchema = createRequestBodySchema({
  dueAt: z
    .string()
    .datetime({ offset: true })
    .nullable()
    .meta({
      description:
        'Shared due date as an ISO 8601 instant with a Z or offset, or null to clear it. ' +
        'Allowed from a year ago to five years ahead.',
      example: '2026-11-03T17:00:00Z',
    }),
})

const TicketTitleBodySchema = createRequestBodySchema({
  title: z.string().min(1).max(300).meta({
    description: 'The new title, trimmed. Renaming to the current title changes nothing',
    example: 'Cannot log in with SSO',
  }),
})

// Standard error responses reused across the write routes.
const writeErrorResponses = {
  400: {
    description: 'Validation error',
    content: { 'application/json': { schema: ValidationErrorSchema } },
  },
  401: {
    description: 'Unauthorized',
    content: { 'application/json': { schema: UnauthorizedErrorSchema } },
  },
  404: {
    description: 'Ticket not found',
    content: { 'application/json': { schema: NotFoundErrorSchema } },
  },
}

const ticketIdParam = {
  name: 'ticketId',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const },
  description: 'Ticket ID',
}

// Register POST /tickets (create)
registerPath('/tickets', {
  post: {
    tags: ['Tickets'],
    summary: 'Create a ticket',
    description: 'Open a ticket as a team API key. Requires a team-role API key.',
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(CreateTicketBodySchema) } },
    },
    responses: {
      ...errorResponses(),
      404: {
        description:
          'An unknown or archived ticket type returns TICKET_TYPE_NOT_FOUND. Other missing resources return NOT_FOUND.',
        content: {
          'application/json': {
            schema: NotFoundErrorSchema.extend({
              error: NotFoundErrorSchema.shape.error.extend({
                code: z.enum(['NOT_FOUND', 'TICKET_TYPE_NOT_FOUND']),
              }),
            }),
          },
        },
      },
      201: {
        description: 'Ticket created',
        content: {
          'application/json': { schema: createItemResponseSchema(TicketSchema, 'Created ticket') },
        },
      },
      400: {
        ...validationErrors('FILE_EXPIRED')[400],
        description: 'Invalid request. For FILE_EXPIRED, upload the file again.',
      },
      401: {
        description: 'Unauthorized',
        content: { 'application/json': { schema: UnauthorizedErrorSchema } },
      },
    },
  },
})

// Register POST /tickets/{ticketId}/reply
registerPath('/tickets/{ticketId}/reply', {
  post: {
    tags: ['Tickets'],
    summary: 'Reply to a ticket',
    description:
      'Send a customer-visible agent reply on a ticket thread. ' + REPLY_IDEMPOTENCY_DESCRIPTION,
    parameters: [ticketIdParam, replyIdempotencyKeyParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(TicketMessageBodySchema) } },
    },
    responses: {
      201: {
        description: 'Reply created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(TicketMessageSchema, 'Created message'),
          },
        },
      },
      ...writeErrorResponses,
      ...validationErrors('FILE_EXPIRED'),
    },
  },
})

// Register POST /tickets/{ticketId}/note
registerPath('/tickets/{ticketId}/note', {
  post: {
    tags: ['Tickets'],
    summary: 'Add an internal note to a ticket',
    description:
      'Add an agent-only internal note (never visible to the requester). ' +
      NOTE_MENTION_DESCRIPTION,
    parameters: [ticketIdParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(TicketMessageBodySchema) } },
    },
    responses: {
      201: {
        description: 'Note created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(TicketMessageSchema, 'Created note'),
          },
        },
      },
      ...writeErrorResponses,
      ...validationErrors('FILE_EXPIRED'),
    },
  },
})

// Register POST /tickets/{ticketId}/status
registerPath('/tickets/{ticketId}/status', {
  post: {
    tags: ['Tickets'],
    summary: 'Set a ticket status',
    description: 'Move a ticket to a workspace status id (see GET /ticket-statuses).',
    parameters: [ticketIdParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(TicketStatusBodySchema) } },
    },
    responses: {
      200: {
        description: 'Updated ticket',
        content: {
          'application/json': { schema: createItemResponseSchema(TicketSchema, 'Updated ticket') },
        },
      },
      ...writeErrorResponses,
    },
  },
})

// Register POST /tickets/{ticketId}/assign
registerPath('/tickets/{ticketId}/assign', {
  post: {
    tags: ['Tickets'],
    summary: 'Assign a ticket',
    description:
      'Assign a ticket to a teammate and/or a team. Pass null to clear a side. Choose an active teammate who can view assigned tickets. Other assignees are refused with 400 INVALID_ASSIGNEE.',
    parameters: [ticketIdParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(TicketAssignBodySchema) } },
    },
    responses: {
      200: {
        description: 'Updated ticket',
        content: {
          'application/json': { schema: createItemResponseSchema(TicketSchema, 'Updated ticket') },
        },
      },
      ...writeErrorResponses,
      400: {
        description: 'Validation error, or the assignee cannot receive this assignment',
        content: { 'application/json': { schema: AssignValidationErrorSchema } },
      },
    },
  },
})

// Register POST /tickets/{ticketId}/priority
registerPath('/tickets/{ticketId}/priority', {
  post: {
    tags: ['Tickets'],
    summary: 'Set a ticket priority',
    description: 'Set the triage priority on a ticket.',
    parameters: [ticketIdParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(TicketPriorityBodySchema) } },
    },
    responses: {
      200: {
        description: 'Updated ticket',
        content: {
          'application/json': { schema: createItemResponseSchema(TicketSchema, 'Updated ticket') },
        },
      },
      ...writeErrorResponses,
    },
  },
})

// Register POST /tickets/{ticketId}/due
registerPath('/tickets/{ticketId}/due', {
  post: {
    tags: ['Tickets'],
    summary: 'Set a ticket due date',
    description:
      'Set, move or clear (null) the due date shared with the customer. Independent of SLA ' +
      'targets. Setting the same value again is a no-op.',
    parameters: [ticketIdParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(TicketDueBodySchema) } },
    },
    responses: {
      200: {
        description: 'Updated ticket',
        content: {
          'application/json': { schema: createItemResponseSchema(TicketSchema, 'Updated ticket') },
        },
      },
      ...writeErrorResponses,
    },
  },
})

// Register POST /tickets/{ticketId}/title
registerPath('/tickets/{ticketId}/title', {
  post: {
    tags: ['Tickets'],
    summary: 'Rename a ticket',
    description: 'Change the title of a ticket. Fires the ticket.updated webhook.',
    parameters: [ticketIdParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(TicketTitleBodySchema) } },
    },
    responses: {
      200: {
        description: 'Updated ticket',
        content: {
          'application/json': { schema: createItemResponseSchema(TicketSchema, 'Updated ticket') },
        },
      },
      ...writeErrorResponses,
    },
  },
})
