/** Server functions that change the help center's settings. */
import { createServerFn } from '@tanstack/react-start'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  updateHelpCenterConfig,
  updateHelpCenterLocaleChrome,
} from '@/lib/server/domains/settings/settings.service'
import {
  updateHelpCenterConfigSchema,
  updateHelpCenterSeoSchema,
  updateHelpCenterLocaleChromeSchema,
} from '@/lib/shared/schemas/help-center-settings'

export const updateHelpCenterConfigFn = createServerFn({ method: 'POST' })
  .validator(updateHelpCenterConfigSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    return updateHelpCenterConfig(data)
  })

export const updateHelpCenterSeoFn = createServerFn({ method: 'POST' })
  .validator(updateHelpCenterSeoSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    return updateHelpCenterConfig({ seo: data })
  })

export const updateHelpCenterLocaleChromeFn = createServerFn({ method: 'POST' })
  .validator(updateHelpCenterLocaleChromeSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    return updateHelpCenterLocaleChrome(data)
  })
