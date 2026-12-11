/**
 * The Languages settings page's read. It is in every page's bundle, as the
 * route loads it; the changes are in `language-settings-changes.ts`.
 */
import { createServerFn } from '@tanstack/react-start'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'

export const getLanguageSettingsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  const { getLanguageSettingsView } =
    await import('@/lib/server/domains/settings/language-settings-view')
  return getLanguageSettingsView()
})
