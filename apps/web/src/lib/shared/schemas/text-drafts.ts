import { z } from 'zod'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { HELP_CENTER_TEXT_LIMITS, MESSENGER_TEXT_LIMITS } from '@/lib/shared/settings-texts'
const language = z.enum(SUPPORTED_LOCALES)
export function draftInput(limits: Readonly<Record<string, number>>) {
  const fields = Object.fromEntries(
    Object.entries(limits).map(([name, max]) => [name, z.string().max(max)])
  )
  return z
    .strictObject({ language, texts: z.strictObject(fields).partial() })
    .refine(
      (input) => Object.values(input.texts).some((v) => v?.trim()),
      'Supply text to translate.'
    )
}
export const helpDraft = draftInput(HELP_CENTER_TEXT_LIMITS)
export const messengerDraft = draftInput(MESSENGER_TEXT_LIMITS)
