/**
 * The help center settings read. It is in every page's bundle, as routes
 * load it; the changes are in `help-center-settings-changes.ts`.
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { getHelpCenterConfig } from '@/lib/server/domains/settings/settings.service'

export const getHelpCenterConfigFn = createServerFn({ method: 'GET' })
  .validator(z.object({}))
  .handler(async () => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    return getHelpCenterConfig()
  })
