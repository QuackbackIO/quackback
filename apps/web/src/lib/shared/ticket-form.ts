/** Validation of a ticket type's form and its option renames. Kept apart from
 *  `tickets.ts`, which every page loads. */
import { z } from 'zod'
import { TICKET_FORM_FIELD_TYPES, type TicketFormField } from './tickets'

/**
 * Validation for one intake-form field. The single source both the client editor
 * (inline validation) and the server write path parse against, so the two never
 * drift. A `select` field must define at least one option.
 */
export const ticketFormFieldSchema = z
  .object({
    key: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[a-z0-9_]+$/, 'Key must be lowercase letters, digits, and underscores'),
    label: z.string().trim().min(1).max(120),
    type: z.enum(TICKET_FORM_FIELD_TYPES),
    required: z.boolean(),
    visibleToCustomer: z.boolean(),
    order: z.number().int(),
    options: z.array(z.string().trim().min(1)).optional(),
  })
  .refine((f) => f.type !== 'select' || (f.options?.length ?? 0) > 0, {
    message: 'A select field must define at least one option',
    path: ['options'],
  })
  .refine((f) => f.type !== 'select' || new Set(f.options).size === f.options?.length, {
    message: 'Duplicate option name',
    path: ['options'],
  })

const fieldPatch = ticketFormFieldSchema.safeExtend({
  optionRenames: z
    .array(z.object({ from: z.string().trim().min(1), to: z.string().trim().min(1) }))
    .optional(),
  /** An archived field comes back only when asked: a form opened before the
   *  archive still lists it. */
  restore: z.literal(true).optional(),
})
export type TicketFormFieldPatch = z.infer<typeof fieldPatch>

// Only explicit renames can move answers. Keep aliases flat, including
// those of removed choices, so saved filters still find their old answers.
export function applyTicketOptionRenames(
  previous: TicketFormField | undefined,
  { optionRenames = [], restore: _, ...field }: TicketFormFieldPatch
): TicketFormField | null {
  const aliases = new Map(Object.entries(previous?.optionAliases ?? {}))
  const current = new Set(aliases.values())
  const renames = new Map<string, string>()
  const targets = new Set<string>()
  for (const { from, to } of optionRenames) {
    if (
      previous?.type !== 'select' ||
      field.type !== 'select' ||
      !previous.options?.includes(from) ||
      !field.options?.includes(to) ||
      previous.options.includes(to) ||
      field.options.includes(from) ||
      renames.has(from) ||
      targets.has(to) ||
      // A removed choice keeps its answers, so its name is not free either.
      current.has(to) ||
      (aliases.has(to) && aliases.get(to) !== from)
    ) {
      return null
    }
    renames.set(from, to)
    targets.add(to)
  }
  if (field.type !== 'select') return field
  for (const [name, current] of aliases) {
    if (targets.has(name)) aliases.delete(name)
    else if (renames.has(current)) aliases.set(name, renames.get(current)!)
  }
  for (const [from, to] of renames) aliases.set(from, to)
  if (field.options?.some((name) => aliases.has(name))) {
    return null
  }
  return aliases.size ? { ...field, optionAliases: Object.fromEntries(aliases) } : field
}

function uniqueKeys(fields: TicketFormField[], ctx: z.RefinementCtx) {
  const seen = new Set<string>()
  for (const f of fields) {
    if (seen.has(f.key)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Duplicate field key '${f.key}'` })
    }
    seen.add(f.key)
  }
}

export const ticketFormSchema = z.array(ticketFormFieldSchema).superRefine(uniqueKeys)
export const ticketFormPatchSchema = z.array(fieldPatch).superRefine(uniqueKeys)
