import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'

export const transcriptOptions = z.strictObject({
  includeInternal: z
    .enum(['true', 'false'])
    .optional()
    .describe('Include internal notes and assignment notices. Default false.'),
})
export const teamTarget = z.strictObject({
  principalId: z
    .string()
    .refine((value) => isValidTypeId(value, 'principal'))
    .describe('Principal ID of the teammate'),
})
export const participantAddress = z.strictObject({
  email: z
    .string()
    .trim()
    .email()
    .max(320)
    .describe('Customer who should receive all future public replies by email'),
})
export const participantTarget = teamTarget.extend({
  principalId: teamTarget.shape.principalId.describe(
    'Principal ID from conversations participants'
  ),
})
export const muteLength = z.strictObject({ days: z.number().int().min(1).max(30) })
export const messageAnchor = z.strictObject({
  messageId: z
    .string()
    .refine((value) => isValidTypeId(value, 'conversation_msg'))
    .describe('Start the unread range at this message'),
})
export const agentStatus = z.strictObject({ availability: z.enum(['online', 'away']) })
