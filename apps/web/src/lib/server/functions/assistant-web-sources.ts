/**
 * Web-source CRUD server fns for the assistant knowledge settings. Listing
 * opens to either AI permission; adding, toggling, setting availability and
 * deleting take the AI permission of every assistant the page is on now and
 * every assistant it is put on (`assertCanChangeAiItem`). Adding a source fetches the URL at write
 * time through the SSRF-guarded fetch (web-source.service.ts); with `crawl`
 * set, same-origin links are followed up to the page cap within the admin's
 * include/exclude path filters, and stores a website the weekly sync reads
 * again. Website-level changes (who uses it, Sync now, delete) take the same
 * rule against every assistant the website or any of its pages is on.
 *
 * An address that cannot be read is returned as `{ ok: false, reason }`, so
 * the page can say why: a thrown error reaches the client without its details.
 * A single page another website already holds is refused the same way
 * (`reason: 'already_added'`), naming that website.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import type { AssistantWebSourceId, AssistantWebsiteId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { requireAuth, assertAnyPermission } from './auth-helpers'
import { AI_ANY_PERMISSIONS } from '@/lib/shared/ai-permissions'
import { assistantAvailabilitySchema } from '@/lib/shared/assistant/availability'
import { assertCanChangeAiItem, requestedAvailability } from './ai-item-access'

const log = logger.child({ component: 'assistant-web-sources' })

const addWebSourceSchema = z.object({
  url: z.url().max(2048),
  /** Follow same-origin links from the seed page, up to the page cap. */
  crawl: z.boolean().optional(),
  /** Path globs (`*` wildcard) a discovered link must match to be crawled. */
  includePaths: z.array(z.string().max(500)).max(50).optional(),
  /** Path globs a discovered link must not match; an exclude always wins. */
  excludePaths: z.array(z.string().max(500)).max(50).optional(),
  maxPages: z.number().int().min(1).max(100).optional(),
  /** Which assistants may use the pages stored. Omitted: every assistant the caller manages. */
  availability: assistantAvailabilitySchema.optional(),
})

const webSourceIdSchema = z.object({ id: z.string() })

const setWebSourceEnabledSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
})

const setWebSourceAvailabilitySchema = z.object({
  id: z.string(),
  availability: assistantAvailabilitySchema,
})

/** All web sources, enabled or not — the admin list shows every source. */
export const listWebSourcesFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('list web sources')
  assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
  const { listWebSources } = await import('@/lib/server/domains/assistant/web-source.service')
  return listWebSources()
})

export const addWebSourceFn = createServerFn({ method: 'POST' })
  .validator(addWebSourceSchema)
  .handler(async ({ data }) => {
    log.info('add web source')
    const ctx = await requireAuth()
    const availability = requestedAvailability(ctx, data.availability)
    assertCanChangeAiItem(ctx, null, availability)
    const { addWebSourceFromUrl } =
      await import('@/lib/server/domains/assistant/web-source.service')
    const { WebsiteReadError, WebPageAlreadyAddedError } =
      await import('@/lib/server/domains/assistant/web-page-fetch')
    try {
      const source = await addWebSourceFromUrl({
        url: data.url,
        availability,
        createdById: ctx.principal.id,
        crawl: data.crawl,
        includePaths: data.includePaths,
        excludePaths: data.excludePaths,
        maxPages: data.maxPages,
      })
      return { ok: true as const, source }
    } catch (err) {
      if (err instanceof WebsiteReadError) return { ok: false as const, reason: err.reason }
      if (err instanceof WebPageAlreadyAddedError) {
        return {
          ok: false as const,
          reason: 'already_added' as const,
          url: err.url,
          website: err.website,
        }
      }
      throw err
    }
  })

export const setWebSourceEnabledFn = createServerFn({ method: 'POST' })
  .validator(setWebSourceEnabledSchema)
  .handler(async ({ data }) => {
    log.info('toggle web source')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { setWebSourceEnabled } =
      await import('@/lib/server/domains/assistant/web-source.service')
    return setWebSourceEnabled(data.id as AssistantWebSourceId, data.enabled, (current) =>
      assertCanChangeAiItem(ctx, current, null)
    )
  })

/** Which assistants may use a page: the Agent, Copilot, both or neither. */
export const setWebSourceAvailabilityFn = createServerFn({ method: 'POST' })
  .validator(setWebSourceAvailabilitySchema)
  .handler(async ({ data }) => {
    log.info('set web source availability')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, data.availability)
    const { setWebSourceAvailability } =
      await import('@/lib/server/domains/assistant/web-source.service')
    return setWebSourceAvailability(data.id as AssistantWebSourceId, data.availability, (current) =>
      assertCanChangeAiItem(ctx, current, data.availability)
    )
  })

export const deleteWebSourceFn = createServerFn({ method: 'POST' })
  .validator(webSourceIdSchema)
  .handler(async ({ data }) => {
    log.info('delete web source')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { deleteWebSource } = await import('@/lib/server/domains/assistant/web-source.service')
    await deleteWebSource(data.id as AssistantWebSourceId, (current) =>
      assertCanChangeAiItem(ctx, current, null)
    )
    return { id: data.id }
  })

// ---------------------------------------------------------------- websites

const websiteIdSchema = z.object({ id: z.string() })

const setWebsiteAvailabilitySchema = z.object({
  id: z.string(),
  availability: assistantAvailabilitySchema,
})

/**
 * The websites, each with its page count, failed pages and last sync, and the
 * notices for new websites removed because their crawl found nothing new.
 */
export const listWebsitesFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('list websites')
  assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
  const [{ listWebsites }, { listWebsiteDropNotices }] = await Promise.all([
    import('@/lib/server/domains/assistant/web-source.service'),
    import('@/lib/server/domains/assistant/website-drop-notices'),
  ])
  // One read, so a website and the notice saying why it left change together.
  const [websites, dropNotices] = await Promise.all([listWebsites(), listWebsiteDropNotices()])
  return { websites, dropNotices }
})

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

/** Sync now. Takes what changing the website takes: every assistant it or a page is on. */
export const syncWebsiteFn = createServerFn({ method: 'POST' })
  .validator(websiteIdSchema)
  .handler(async ({ data }) => {
    log.info('sync website')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { requestWebsiteSync } = await import('@/lib/server/domains/assistant/web-source.service')
    return requestWebsiteSync(data.id as AssistantWebsiteId, (current) =>
      assertCanChangeAiItem(ctx, current, null)
    )
  })

/** Who uses a website: set on the website and each of its pages. */
export const setWebsiteAvailabilityFn = createServerFn({ method: 'POST' })
  .validator(setWebsiteAvailabilitySchema)
  .handler(async ({ data }) => {
    log.info('set website availability')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, data.availability)
    const { setWebsiteAvailability } =
      await import('@/lib/server/domains/assistant/web-source.service')
    await setWebsiteAvailability(data.id as AssistantWebsiteId, data.availability, (current) =>
      assertCanChangeAiItem(ctx, current, data.availability)
    )
    return { id: data.id }
  })

/** Delete a website and every one of its pages. */
export const deleteWebsiteFn = createServerFn({ method: 'POST' })
  .validator(websiteIdSchema)
  .handler(async ({ data }) => {
    log.info('delete website')
    const ctx = await requireAuth()
    assertCanChangeAiItem(ctx, null, null)
    const { deleteWebsite } = await import('@/lib/server/domains/assistant/web-source.service')
    await deleteWebsite(data.id as AssistantWebsiteId, (current) =>
      assertCanChangeAiItem(ctx, current, null)
    )
    return { id: data.id }
  })
