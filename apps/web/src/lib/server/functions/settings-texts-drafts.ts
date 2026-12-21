/**
 * Server functions for an AI draft of a workspace's short settings texts in
 * one language, which the page puts in its form without saving.
 */
import { createServerFn } from '@tanstack/react-start'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { helpDraft, messengerDraft } from '@/lib/shared/schemas/text-drafts'

/** Drops the fields that were not sent. */
function given(texts: Record<string, string | undefined>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(texts).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

export const draftHelpCenterTextsFn = createServerFn({ method: 'POST' })
  .validator(helpDraft)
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
  .validator(messengerDraft)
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
