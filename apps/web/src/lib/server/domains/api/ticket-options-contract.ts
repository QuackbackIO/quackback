import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { ticketStatusPatch, ticketTypePatch } from '@/lib/shared/schemas/ticket-settings'
export {
  createTicketTypeSchema,
  createTicketStatusSchema,
  ticketStageLabels,
} from '@/lib/shared/schemas/ticket-settings'

export const editTicketType = ticketTypePatch.refine((value) => Object.keys(value).length > 0)
export const editTicketStatus = ticketStatusPatch.refine((value) => Object.keys(value).length > 0)
export const statusOrder = z.strictObject({
  orderedIds: z
    .array(z.string().refine((id) => isValidTypeId(id, 'ticket_status')))
    .min(1)
    .max(1000)
    .refine((list) => new Set(list).size === list.length),
})
