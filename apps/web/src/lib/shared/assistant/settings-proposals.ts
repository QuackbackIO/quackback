import { z } from 'zod'
import {
  brandingPatchSchema,
  messengerBasicsSchema,
  modulesSchema,
  portalBasicsSchema,
} from '@/lib/shared/schemas/settings'
import { officeHoursScheduleSchema } from '@/lib/shared/office-hours'
import { workflowAbandonedAutoCloseSchema } from '@/lib/shared/workflows/abandoned-auto-close'
import { workflowCloseSpamSchema } from '@/lib/shared/workflows/close-spam'
import { defaultSlaPolicySchema } from '@/lib/shared/sla/default-policy'
import { statusSettingsSchema } from '@/lib/shared/status-settings'
import { changelogSettingsSchema } from '@/lib/shared/changelog-settings'
import { helpCenterPatchSchema } from '@/lib/shared/schemas/help-center-settings'
import { languagesPatchSchema } from '@/lib/shared/languages-settings'

export const SETTINGS_AREAS = [
  'branding',
  'portal',
  'messenger',
  'modules',
  'office_hours',
  'changelog',
  'routing',
  'email_ack',
  'auto_close',
  'close_spam',
  'default_sla',
  'status',
  'help_center',
  'languages',
] as const
export const settingsAreaSchema = z.enum(SETTINGS_AREAS)
export type SettingsArea = z.infer<typeof settingsAreaSchema>
const officeHoursShape = officeHoursScheduleSchema.shape
/** Only the office hours fields a request names; Apply merges them onto the schedule. */
const officeHoursPatchSchema = z
  .object({
    enabled: officeHoursShape.enabled.optional(),
    timezone: officeHoursShape.timezone.optional(),
    intervals: officeHoursShape.intervals.optional(),
    holidays: officeHoursShape.holidays.unwrap().optional(),
  })
  .strict()
export const settingsPatchSchemas = {
  branding: brandingPatchSchema,
  portal: portalBasicsSchema,
  messenger: messengerBasicsSchema,
  modules: modulesSchema,
  office_hours: officeHoursPatchSchema,
  changelog: changelogSettingsSchema.strict(),
  routing: z.strictObject({ enabled: z.boolean() }),
  email_ack: z.strictObject({ enabled: z.boolean() }),
  auto_close: workflowAbandonedAutoCloseSchema.strict(),
  close_spam: workflowCloseSpamSchema.strict(),
  default_sla: defaultSlaPolicySchema.strict(),
  // Only modules.statusPage publishes the page. The older enabled field
  // is deliberately not accepted on this settings surface.
  status: statusSettingsSchema
    .omit({ enabled: true })
    .extend({ allowedSegmentIds: z.array(z.string().min(1).max(128)).max(500).optional() })
    .strict(),
  help_center: helpCenterPatchSchema,
  languages: languagesPatchSchema,
} as const
export const settingsChangeInputSchema = z.discriminatedUnion('area', [
  z.object({ area: z.literal('branding'), patch: settingsPatchSchemas.branding }).strict(),
  z.object({ area: z.literal('portal'), patch: settingsPatchSchemas.portal }).strict(),
  z.object({ area: z.literal('messenger'), patch: settingsPatchSchemas.messenger }).strict(),
  z.object({ area: z.literal('modules'), patch: settingsPatchSchemas.modules }).strict(),
  z.object({ area: z.literal('office_hours'), patch: settingsPatchSchemas.office_hours }).strict(),
  z.object({ area: z.literal('routing'), patch: settingsPatchSchemas.routing }).strict(),
  z.object({ area: z.literal('email_ack'), patch: settingsPatchSchemas.email_ack }).strict(),
  z.object({ area: z.literal('auto_close'), patch: settingsPatchSchemas.auto_close }).strict(),
  z.object({ area: z.literal('close_spam'), patch: settingsPatchSchemas.close_spam }).strict(),
  z.object({ area: z.literal('default_sla'), patch: settingsPatchSchemas.default_sla }).strict(),
  z.object({ area: z.literal('status'), patch: settingsPatchSchemas.status }).strict(),
  z.object({ area: z.literal('changelog'), patch: settingsPatchSchemas.changelog }).strict(),
  z.object({ area: z.literal('help_center'), patch: settingsPatchSchemas.help_center }).strict(),
  z.object({ area: z.literal('languages'), patch: settingsPatchSchemas.languages }).strict(),
])
export type SettingsChangeInput = z.infer<typeof settingsChangeInputSchema>
const jsonValue: z.ZodType<unknown> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(jsonValue),
    z.record(z.string(), jsonValue),
  ])
)
/** Additional switches written when activating a module or Messenger. */
export const SETTINGS_EFFECTS = [
  'messengerTab',
  'widget',
  'supportInbox',
  'portalSupport',
  'messengerEnabled',
  'helpTab',
  'statusEnabled',
] as const
export type SettingsEffect = (typeof SETTINGS_EFFECTS)[number]
const changeSchema = z
  .object({
    id: z.string(),
    area: settingsAreaSchema,
    path: z
      .array(
        z
          .string()
          .regex(/^[a-zA-Z][a-zA-Z0-9_]*$/)
          .refine((v) => !['__proto__', 'constructor', 'prototype'].includes(v))
      )
      .min(1)
      .max(3),
    before: jsonValue,
    after: jsonValue,
    settingsHref: z.string().startsWith('/admin/settings/'),
    beforePreview: z.string().nullable().optional(),
    afterPreview: z.string().nullable().optional(),
    effects: z.array(z.enum(SETTINGS_EFFECTS)).max(SETTINGS_EFFECTS.length).optional(),
  })
  .strict()
  .refine((change) => change.id === `${change.area}.${change.path.join('.')}`)
  .refine((change) => change.area !== 'branding' || change.path[0] !== 'website')
export const settingsProposalSchema = z
  .object({
    kind: z.literal('settings'),
    version: z.literal(1),
    changes: z.array(changeSchema).min(1).max(80),
  })
  .strict()
  .refine((proposal) => new Set(proposal.changes.map((c) => c.id)).size === proposal.changes.length)
export type SettingsProposal = z.infer<typeof settingsProposalSchema>
export type SettingsChange = SettingsProposal['changes'][number]
export function selectSettingsChanges(proposal: SettingsProposal, ids: string[]): SettingsChange[] {
  if (
    ids.length === 0 ||
    new Set(ids).size !== ids.length ||
    ids.some((id) => !proposal.changes.some((c) => c.id === id))
  )
    throw new Error('Invalid settings change selection')
  const selected = new Set(ids)
  return proposal.changes.filter((change) => selected.has(change.id))
}
