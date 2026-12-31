import { z } from 'zod'
export const macroScopeSchema = z.enum(['support', 'feedback', 'both'])

/** The bundled-action union, validated on write (mirrors the schema type). */
export const macroActionSchema = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('assign_agent'), principalId: z.string().min(1) }),
  z.strictObject({ type: z.literal('assign_team'), teamId: z.string().min(1) }),
  z.strictObject({ type: z.literal('add_tag'), tagId: z.string().min(1) }),
  z.strictObject({
    type: z.literal('set_priority'),
    priority: z.enum(['none', 'low', 'medium', 'high', 'urgent']),
  }),
  z.strictObject({
    type: z.literal('snooze'),
    preset: z.enum(['until_reply', 'tomorrow', 'next_week']),
  }),
  z.strictObject({ type: z.literal('close') }),
  z.strictObject({
    type: z.literal('set_attribute'),
    key: z.string().min(1).max(80),
    // The JSON value shapes per field type; validation AGAINST the definition
    // (option ids, number finiteness) happens in the domain writer at apply.
    value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.null()]),
  }),
])

export const listMacrosSchema = z
  .object({ surface: z.enum(['support', 'feedback']).optional() })
  .optional()

// A teammate hand-types both fields from the macro manager form, so these
// stay tight.
const MACRO_NAME_MAX = 80
const MACRO_BODY_MAX = 4000

export const createMacroSchema = z.strictObject({
  name: z.string().trim().min(1).max(MACRO_NAME_MAX),
  body: z.string().min(1).max(MACRO_BODY_MAX),
  scope: macroScopeSchema.default('support'),
  actions: z.array(macroActionSchema).max(20).default([]),
})

export const updateMacroSchema = z.strictObject({
  id: z.string(),
  name: z.string().trim().min(1).max(MACRO_NAME_MAX).optional(),
  body: z.string().min(1).max(MACRO_BODY_MAX).optional(),
  scope: macroScopeSchema.optional(),
  actions: z.array(macroActionSchema).max(20).optional(),
})
