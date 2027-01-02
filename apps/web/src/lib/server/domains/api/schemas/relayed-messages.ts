/**
 * Messages an integration adds in a customer's name, to a conversation or a
 * customer ticket.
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
import { NotFoundErrorSchema } from './common'
import {
  ConflictErrorSchema,
  ForbiddenErrorSchema,
  errorResponses,
  validationErrors,
} from './errors'
import { MessageSchema } from './conversations'
import { TicketMessageSchema } from './tickets'
import { MAX_OWNER_ATTACHMENTS } from '@/lib/shared/files/file-types'

const content = z.string().min(1).max(4000).meta({ description: 'Message body as markdown' })

const attachments = z
  .array(z.object({ fileId: TypeIdSchema.meta({ description: 'Id returned by POST /files' }) }))
  .max(MAX_OWNER_ATTACHMENTS)
  .optional()
  .meta({
    description:
      'Files uploaded with this API key and not sent yet, or files the customer uploaded. File types customers may not send are refused.',
  })

const VisitorMessageBodySchema = createRequestBodySchema({
  content,
  attachments,
  visitorPrincipalId: z.string().optional().meta({
    description: "Optional check: the request is refused unless this is the conversation's visitor",
  }),
})

const RequesterMessageBodySchema = createRequestBodySchema({
  content,
  attachments,
  requesterPrincipalId: z.string().optional().meta({
    description: "Optional check: the request is refused unless this is the ticket's requester",
  }),
})

const idParam = (name: string, description: string) => ({
  name,
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const },
  description,
})

const refusals = (notFound: string, conflict: string) => ({
  ...errorResponses(429),
  ...validationErrors('FILE_EXPIRED'),
  403: {
    description:
      'The key lacks conversation.send_on_behalf or write:chat, or the customer is blocked.',
    content: { 'application/json': { schema: ForbiddenErrorSchema } },
  },
  404: {
    description: notFound,
    content: { 'application/json': { schema: NotFoundErrorSchema } },
  },
  409: {
    description: conflict,
    content: { 'application/json': { schema: ConflictErrorSchema } },
  },
})

const description = (who: string) =>
  `Adds a message the ${who} wrote elsewhere, for example in your own support inbox. It is stored as the ${who}'s message, marked as sent through the API, and handled like one they sent themselves: the thread reopens, the team is notified and the ${who} is not. Requires the conversation.send_on_behalf permission, which only the Owner and Admin roles include.`

registerPath('/conversations/{conversationId}/visitor-messages', {
  post: {
    tags: ['Conversations'],
    summary: "Add a visitor's message",
    description: description('visitor'),
    parameters: [idParam('conversationId', 'Conversation ID')],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(VisitorMessageBodySchema) } },
    },
    responses: {
      201: {
        description: 'Message created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(MessageSchema, 'Created message'),
          },
        },
      },
      ...refusals(
        'Conversation not found',
        'The visitor does not match, is a teammate or has been removed, or the conversation is closed to replies.'
      ),
    },
  },
})

registerPath('/tickets/{ticketId}/requester-messages', {
  post: {
    tags: ['Tickets'],
    summary: "Add a requester's message",
    description: description('requester'),
    parameters: [idParam('ticketId', 'Ticket ID')],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(RequesterMessageBodySchema) } },
    },
    responses: {
      201: {
        description: 'Message created',
        content: {
          'application/json': {
            schema: createItemResponseSchema(TicketMessageSchema, 'Created message'),
          },
        },
      },
      ...refusals(
        'Ticket not found',
        'Not a customer ticket, no requester, the requester does not match, is a teammate or has been removed, or the conversation is closed to replies.'
      ),
    },
  },
})
