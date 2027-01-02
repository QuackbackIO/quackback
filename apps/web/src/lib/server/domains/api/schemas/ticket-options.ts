import { resource } from './resource'
import { NotFoundErrorSchema } from './common'
import {
  createTicketTypeSchema,
  editTicketType,
  createTicketStatusSchema,
  editTicketStatus,
  statusOrder,
  ticketStageLabels,
} from '../ticket-options-contract'
import { z } from 'zod'
import { TypeIdSchema as id } from '../openapi'
import { TicketStatusSchema } from './tickets'
import { ticketFormFieldSchema } from '@/lib/shared/ticket-form'
const notFound = {
  description: 'Ticket type not found',
  schema: NotFoundErrorSchema.extend({
    error: NotFoundErrorSchema.shape.error.extend({ code: z.literal('TICKET_TYPE_NOT_FOUND') }),
  }),
}

const field = ticketFormFieldSchema.safeExtend({
  optionAliases: z.record(z.string(), z.string()).optional(),
})
const kind = z.object({
  id,
  name: z.string(),
  slug: z.string(),
  category: z.string(),
  icon: z.string().nullable(),
  color: z.string(),
  fields: z.array(field),
  archivedFields: z.array(field.safeExtend({ archivedAt: z.string() })).optional(),
  pausedWorkflowIds: z
    .array(id)
    .optional()
    .describe('Workflows an archived field paused, or still paused after a restore.'),
  isDefault: z.boolean(),
  position: z.number(),
  intakeVisible: z.boolean(),
  archived: z.boolean(),
})

resource('/ticket-types', 'Tickets', {
  get: { summary: 'List active ticket types and intake forms', data: z.array(kind) },
  post: {
    summary: 'Create a ticket type and optional intake form',
    body: createTicketTypeSchema,
    created: true,
    data: kind,
  },
})
resource('/ticket-types/{ticketTypeId}', 'Tickets', {
  get: { summary: 'Inspect a ticket type and its form', data: kind, notFound },
  patch: {
    summary: 'Change the name, category or form of a ticket type',
    description:
      'Send the updated options and optional optionRenames on each changed select field. Each rename gives the previous name in from and the new name in to. Without a rename, missing options are removed. A field you leave out is archived: its answers are kept and live workflows that use it are paused. To bring it back, send it again with restore set to true. Paused workflows stay paused. Requires write:chat and ticket.manage_types. Repeating only the current default or category leaves the type unchanged. A move returns 403 if tickets use the type or it is the category default. For a type in use, create a new type instead. Before moving a default, set another default in the same category. If another edit changed the default (409), reload the types and try again.',
    body: editTicketType,
    notFound,
    data: kind,
  },
  delete: { summary: 'Archive a ticket type without deleting its history', data: kind, notFound },
})
resource('/ticket-types/usage', 'Tickets', {
  get: {
    summary: 'Show ticket types including archived ones with usage',
    data: z.array(kind.extend({ ticketCount: z.number() })),
  },
})
resource('/ticket-types/{ticketTypeId}/restore', 'Tickets', {
  post: { summary: 'Restore an archived ticket type', data: kind, notFound },
})
resource('/ticket-statuses', 'Tickets', {
  post: {
    summary: 'Create a ticket status with an optional customer stage',
    body: createTicketStatusSchema,
    created: true,
    data: TicketStatusSchema,
  },
})
resource('/ticket-statuses/{ticketStatusId}', 'Tickets', {
  patch: {
    summary: 'Update a ticket status or customer stage',
    body: editTicketStatus,
    data: TicketStatusSchema,
  },
  delete: {
    summary: 'Remove an unused ticket status',
    data: z.object({ id, deleted: z.boolean() }),
  },
})
resource('/ticket-statuses/order', 'Tickets', {
  put: {
    summary: 'Set the order using all ticket status IDs',
    body: statusOrder,
    data: statusOrder,
  },
})
resource('/ticket-statuses/stages', 'Tickets', {
  get: { summary: 'Show customer-facing stage labels', data: ticketStageLabels },
  put: {
    summary: 'Replace the four customer-facing stage labels',
    body: ticketStageLabels,
    data: ticketStageLabels,
  },
})
