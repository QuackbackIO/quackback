import { z } from 'zod'
import { skillAssignmentsSchema, skillInputSchema } from '@/lib/shared/assistant/skills'
import {
  ASSISTANT_GUIDANCE_NAME_MAX_LENGTH,
  ASSISTANT_GUIDANCE_INSTRUCTION_MAX_LENGTH,
  ASSISTANT_GUIDANCE_APPLIES_WHEN_MAX_LENGTH,
} from '@/lib/shared/assistant/guidance'
import { assistantAvailabilitySchema } from '@/lib/shared/assistant/availability'

const assignments = skillAssignmentsSchema.strict()
const skillFields = skillInputSchema
  .pick({ name: true, instructions: true, whenToUse: true })
  .extend({ assignments, enabled: z.boolean() })
  .strict()
const nonempty = (v: object) => Object.keys(v).length > 0
export const newSkill = skillFields.extend({
  assignments: assignments.default({ agent: false, copilot: false }),
  enabled: z.boolean().default(true),
})
export const patchSkill = skillFields.partial().refine(nonempty)
const guidance = z.strictObject({
  name: z.string().trim().min(1).max(ASSISTANT_GUIDANCE_NAME_MAX_LENGTH),
  instruction: z.string().trim().min(1).max(ASSISTANT_GUIDANCE_INSTRUCTION_MAX_LENGTH),
  appliesWhen: z.string().max(ASSISTANT_GUIDANCE_APPLIES_WHEN_MAX_LENGTH).nullish(),
  availability: assistantAvailabilitySchema
    .strict()
    .refine((value) => value.agent || value.copilot)
    .optional()
    .describe('Defaults to the assistants you manage on creation.'),
  enabled: z.boolean().optional(),
  priority: z.int32().optional(),
})
export const newGuidance = guidance
export const patchGuidance = guidance.partial().refine(nonempty)
export const orderGuidance = z.strictObject({
  ruleIds: z
    .array(z.string())
    .min(1)
    .max(1000)
    .refine((values) => new Set(values).size === values.length),
})
