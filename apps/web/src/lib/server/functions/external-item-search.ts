/**
 * Server function for searching an integration's existing remote items by title
 * (IF WO-15) — powers "link an existing issue" by typing a title instead of
 * pasting a URL. Dispatches via each provider's `externalLinks.search`
 * capability; returns `[]` where the provider doesn't implement search (the UI
 * degrades to paste-a-URL).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import type { RemoteItemMatch } from '@/lib/server/integrations/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'external-item-search' })

const searchSchema = z.object({
  integrationType: z.string().min(1).max(50),
  query: z.string().trim().min(1).max(160),
})

export type { RemoteItemMatch }

export const searchExternalItemsFn = createServerFn({ method: 'POST' })
  .validator(searchSchema)
  .handler(async ({ data }): Promise<RemoteItemMatch[]> => {
    log.debug({ integration_type: data.integrationType }, 'search external items')
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const { searchTracker } = await import('@/lib/server/integrations/manual-links')
    return searchTracker(data.integrationType, data.query)
  })
