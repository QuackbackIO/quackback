import { z } from 'zod'
import { REACTION_EMOJIS } from '@/lib/shared/db-types'
import { MAX_CONVERSATION_MESSAGE_LENGTH } from '@/lib/shared/conversation/types'

export const messageEdit = z.strictObject({
  content: z
    .string()
    .trim()
    .min(1)
    .max(MAX_CONVERSATION_MESSAGE_LENGTH)
    .describe('Replace the message body with plain text, including any inline formatting'),
})
export const messageReaction = z.strictObject({ emoji: z.enum(REACTION_EMOJIS) })
export const messageQuery = z.strictObject({
  includeInternal: z
    .enum(['true', 'false'])
    .optional()
    .describe('Allow retrieval of an internal note. Default false.'),
})
