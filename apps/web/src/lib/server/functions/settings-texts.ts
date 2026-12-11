/**
 * Server functions for the languages of a workspace's short settings texts:
 * which languages each page offers, and an AI draft of one, which the page
 * puts in its form without saving.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { HELP_CENTER_TEXT_LIMITS, MESSENGER_TEXT_LIMITS } from '@/lib/shared/settings-texts'

/** The texts to draft from, each within its own limit. */
function draftSchema(limits: Readonly<Record<string, number>>) {
  const fields = Object.entries(limits).map(([key, max]) => [key, z.string().max(max)])
  return z.object({
    language: z.enum(SUPPORTED_LOCALES),
    texts: z.object(Object.fromEntries(fields) as Record<string, z.ZodString>).partial(),
  })
}

/** Drops the fields that were not sent. */
function given(texts: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(texts).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

export const getHelpCenterTextLanguagesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
  const { getTextLanguages } = await import('@/lib/server/domains/settings/settings-text-drafts')
  return getTextLanguages('help_center')
})

export const getMessengerTextLanguagesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  const { getTextLanguages } = await import('@/lib/server/domains/settings/settings-text-drafts')
  return getTextLanguages('messenger')
})

/** The supported languages, the default first, for Copilot's "Translate to". */
export const getCopilotLanguagesFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.COPILOT_USE })
  const { getSupportedLanguages } =
    await import('@/lib/server/domains/settings/supported-languages')
  const { defaultLanguage, extra } = await getSupportedLanguages()
  return [defaultLanguage, ...extra]
})

export const draftHelpCenterTextsFn = createServerFn({ method: 'POST' })
  .validator(draftSchema(HELP_CENTER_TEXT_LIMITS))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    const { draftSettingsTexts } =
      await import('@/lib/server/domains/settings/settings-text-drafts')
    return draftSettingsTexts({
      area: 'help_center',
      language: data.language,
      texts: given(data.texts),
    })
  })

export const draftMessengerTextsFn = createServerFn({ method: 'POST' })
  .validator(draftSchema(MESSENGER_TEXT_LIMITS))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { draftSettingsTexts } =
      await import('@/lib/server/domains/settings/settings-text-drafts')
    return draftSettingsTexts({
      area: 'messenger',
      language: data.language,
      texts: given(data.texts),
    })
  })
