/**
 * Which languages each page of short settings texts offers. These are in
 * every page's bundle, as routes load them; the drafts are in
 * `settings-texts-drafts.ts`.
 */
import { createServerFn } from '@tanstack/react-start'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'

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
