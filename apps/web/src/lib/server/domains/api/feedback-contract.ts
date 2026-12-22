import { z } from 'zod'
import { isValidTypeId } from '@quackback/ids'

export const movePostBody = z.strictObject({
  boardId: z.string().refine((id) => isValidTypeId(id, 'board')),
})
export const postEtaBody = z.strictObject({
  eta: z
    .string()
    .regex(/^[1-9]\d{3}-(0[1-9]|1[0-2])$/)
    .nullable()
    .describe('Estimated delivery month (YYYY-MM) or null to clear'),
})
export const postLockBody = z.strictObject({ locked: z.boolean() })
export const reactionBody = z.strictObject({
  action: z.enum(['add', 'remove']),
  emoji: z.string().trim().min(1).max(32),
})
export const roadmapOrderBody = z.strictObject({
  roadmapIds: z
    .array(z.string().refine((id) => isValidTypeId(id, 'roadmap')))
    .min(1)
    .max(1000)
    .refine((ids) => new Set(ids).size === ids.length, 'Send each roadmap exactly once'),
})
