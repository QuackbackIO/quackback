/**
 * Dismissing the notice for a new website removed because its crawl found
 * nothing new. Either AI permission may dismiss one, as either may list them
 * (`listWebsitesFn`).
 *
 * Kept out of `assistant-web-sources.ts`: the training page's route loader
 * reads that module, so its server-fn stubs ship in the entry chunk every
 * page loads. Only the lazy Websites section calls this one.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { logger } from '@/lib/server/logger'
import { requireAuth, assertAnyPermission } from './auth-helpers'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'

const log = logger.child({ component: 'assistant-website-notices' })

/** A notice is identified by what it says; any string the list returned. */
// Two seed addresses of up to 2048 characters each, plus the JSON around them.
const dismissWebsiteDropNoticeSchema = z.object({ id: z.string().min(1).max(4200) })

/** Dismiss the notice for a removed website. */
export const dismissWebsiteDropNoticeFn = createServerFn({ method: 'POST' })
  .validator(dismissWebsiteDropNoticeSchema)
  .handler(async ({ data }) => {
    log.info('dismiss website drop notice')
    assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
    const { dismissWebsiteDropNotice } =
      await import('@/lib/server/domains/assistant/website-drop-notices')
    await dismissWebsiteDropNotice(data.id)
    return { id: data.id }
  })
