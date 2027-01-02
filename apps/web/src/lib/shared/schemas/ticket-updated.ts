import { z } from 'zod'
import { TICKET_TYPES } from '../db-types'
import { ATTRIBUTE_SOURCES } from '../conversation/attribute-values'

const option = z.object({ id: z.string().optional(), name: z.string() })
const value = z.union([z.string(), z.boolean(), z.number(), option, z.array(option), z.null()])

export const ticketUpdatedSchema = z.object({
  ticket: z.object({
    id: z.string(),
    number: z.number(),
    type: z.enum(TICKET_TYPES),
    ticketTypeId: z.string().nullable(),
  }),
  changedBy: z.object({
    source: z.enum([...ATTRIBUTE_SOURCES, 'api']),
    principalId: z.string().nullable(),
    workflowId: z.string().optional(),
  }),
  changes: z
    .record(
      z.string(),
      z.object({
        source: z.enum(['workspace', 'ticket_type']),
        key: z.string(),
        label: z.string(),
        type: z.string(),
        from: value,
        to: value,
      })
    )
    .refine((changes) => Object.keys(changes).length > 0),
})

export type TicketUpdatedPayload = z.infer<typeof ticketUpdatedSchema>
