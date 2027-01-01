/**
 * Tickets API Schema Registrations — participants: the customers a customer
 * ticket is shared with. They read and reply on the ticket's thread from the
 * portal and the widget, and follow it. Reading rides ticket.view; sharing
 * rides ticket.reply.
 */
import 'zod-openapi'
import { z } from 'zod'
import { registerPath, TypeIdSchema, createRequestBodySchema, asSchema } from '../openapi'
import { UnauthorizedErrorSchema, NotFoundErrorSchema, ValidationErrorSchema } from './common'

const ticketIdParam = {
  name: 'ticketId',
  in: 'path' as const,
  required: true,
  schema: { type: 'string' as const },
  description: 'Ticket ID',
}

const unauthorized = {
  description: 'Unauthorized',
  content: { 'application/json': { schema: UnauthorizedErrorSchema } },
}
const notFound = {
  description: 'Ticket not found',
  content: { 'application/json': { schema: NotFoundErrorSchema } },
}
export const TicketParticipantSchema = z.object({
  principalId: TypeIdSchema.meta({ example: 'principal_01h455vb4pex5vsknk084sn02q' }),
  displayName: z.string().nullable().meta({ example: 'Grace Hopper' }),
  email: z.string().nullable().meta({ example: 'grace@example.com' }),
  avatarUrl: z.string().nullable(),
  addedByPrincipalId: TypeIdSchema.nullable().meta({
    description: 'Who shared it with them (a teammate, an API key, or the requester)',
  }),
})

const ParticipantListSchema = z
  .object({ data: z.array(TicketParticipantSchema) })
  .meta({ description: 'The customers the ticket is shared with' })

const AddParticipantBodySchema = createRequestBodySchema({
  email: z.string().meta({
    description:
      "The person's email address: their account, a contact we already have, or a new contact",
    example: 'grace@example.com',
  }),
})

registerPath('/tickets/{ticketId}/participants', {
  get: {
    tags: ['Tickets'],
    summary: "List a ticket's participants",
    description:
      'The customers a customer ticket is shared with, besides its requester. Empty for a ticket that cannot be shared.',
    parameters: [ticketIdParam],
    responses: {
      200: {
        description: 'Participants',
        content: { 'application/json': { schema: ParticipantListSchema } },
      },
      401: unauthorized,
      404: notFound,
    },
  },
  post: {
    tags: ['Tickets'],
    summary: 'Share a ticket with a customer',
    description:
      'Share a customer ticket with someone by email: they can read and reply on its thread from the portal and the widget, they follow it, and they get an email saying it was shared. Only a customer ticket with a conversation thread can be shared, with up to 20 people. Sharing with someone who already has it changes nothing.',
    parameters: [ticketIdParam],
    requestBody: {
      required: true,
      content: { 'application/json': { schema: asSchema(AddParticipantBodySchema) } },
    },
    responses: {
      200: {
        description: 'Already shared with them; the participants, unchanged',
        content: { 'application/json': { schema: ParticipantListSchema } },
      },
      201: {
        description: 'Shared; the participants after the change',
        content: { 'application/json': { schema: ParticipantListSchema } },
      },
      400: {
        description:
          'Validation error: not an email address, a ticket that cannot be shared, or one already shared with 20 people',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      401: unauthorized,
      404: notFound,
    },
  },
})

registerPath('/tickets/{ticketId}/participants/{principalId}', {
  delete: {
    tags: ['Tickets'],
    summary: 'Stop sharing a ticket with a customer',
    description:
      'Take someone off a shared ticket: they lose the thread and stop following it. Succeeds whether or not it was shared with them.',
    parameters: [
      ticketIdParam,
      {
        name: 'principalId',
        in: 'path' as const,
        required: true,
        schema: { type: 'string' as const },
        description: "The participant's principal ID",
      },
    ],
    responses: {
      204: { description: 'Not shared with them' },
      400: {
        description: 'Validation error',
        content: { 'application/json': { schema: ValidationErrorSchema } },
      },
      401: unauthorized,
      404: notFound,
    },
  },
})
