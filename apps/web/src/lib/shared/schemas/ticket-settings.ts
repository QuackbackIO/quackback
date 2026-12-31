import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'
import { TICKET_TYPES, TICKET_STATUS_CATEGORIES, TICKET_STAGES } from '@/lib/shared/db-types'
import { ticketFormSchema, ticketFormPatchSchema } from '@/lib/shared/ticket-form'
import { HexColorFormatSchema } from './taxonomy'

export const ticketTypeIdSchema = z
  .string()
  .refine((id) => isValidTypeId(id, 'ticket_type'), { message: 'Invalid ticket type id' })
export const createTicketTypeSchema = z.strictObject({
  name: z.string().trim().min(1).max(60),
  category: z.enum(TICKET_TYPES),
  slug: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_]*$/, 'Lowercase letters, digits, and underscores')
    .max(64)
    .optional(),
  icon: z.string().trim().max(16).nullish(),
  color: HexColorFormatSchema.optional(),
  fields: ticketFormSchema.optional(),
  intakeVisible: z.boolean().optional(),
  isDefault: z.boolean().optional(),
})
export const ticketTypePatch = createTicketTypeSchema
  .partial()
  .extend({ fields: ticketFormPatchSchema.optional(), position: z.number().int().optional() })
export const updateTicketTypeSchema = ticketTypePatch.extend({ id: ticketTypeIdSchema })

export const createTicketStatusSchema = z.strictObject({
  name: z.string().trim().min(1).max(50),
  color: HexColorFormatSchema,
  category: z.enum(TICKET_STATUS_CATEGORIES),
  publicStage: z.enum(TICKET_STAGES).nullable().optional(),
})
export const ticketStatusPatch = createTicketStatusSchema
  .partial()
  .extend({ position: z.number().int().optional() })
const stageLabel = z.string().trim().min(1).max(60)
export const ticketStageLabels = z.strictObject({
  received: stageLabel,
  in_progress: stageLabel,
  awaiting_requester: stageLabel,
  resolved: stageLabel,
})
