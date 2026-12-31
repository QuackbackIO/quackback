import { z } from 'zod'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
export { helpDraft, messengerDraft } from '@/lib/shared/schemas/text-drafts'
import { updateWidgetConfigSchema } from '@/lib/shared/schemas/widget-settings'

const language = z.enum(SUPPORTED_LOCALES)
export const languagePreview = z.strictObject({ language })
export const widgetChange = updateWidgetConfigSchema
  .extend({ revision: z.string().regex(/^[a-f0-9]{64}$/) })
  .refine((input) => Object.keys(input).length > 1, 'Specify at least one widget setting.')
