/**
 * Who holds a web page, as the admin list names websites, and the refusal an
 * add of a single page gets when another website already holds it.
 */
import {
  db,
  eq,
  assistantWebSources,
  assistantWebsites,
  type AssistantWebsite,
  type Transaction,
} from '@/lib/server/db'
import { NotFoundError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { WebPageAlreadyAddedError } from './web-page-fetch'

const log = logger.child({ component: 'assistant-web-sources' })

/** The page stored at `url` and the website holding it, or null when no page is stored there. */
export async function pageHolder(
  url: string,
  executor: typeof db | Transaction = db
): Promise<{ id: string; site: AssistantWebsite | null } | null> {
  const [held] = await executor
    .select({ id: assistantWebSources.id, site: assistantWebsites })
    .from(assistantWebSources)
    .leftJoin(assistantWebsites, eq(assistantWebsites.id, assistantWebSources.websiteId))
    .where(eq(assistantWebSources.url, url))
  return held ?? null
}

/**
 * The refusal for a single page already held at `url`, naming its website.
 * A page gone since the insert met it is not found.
 */
export async function webPageAlreadyAdded(url: string): Promise<Error> {
  const held = await pageHolder(url)
  if (!held) return new NotFoundError('NOT_FOUND', 'Web source not found')
  const { site } = held
  log.info({ url, website_id: site?.id }, 'web page not added: already added')
  return new WebPageAlreadyAddedError(
    url,
    site && { id: site.id, seedUrl: site.seedUrl, mode: site.mode, label: websiteLabel(site) }
  )
}

/** A website as the admin list names it. */
export function websiteLabel(
  site: Pick<AssistantWebsite, 'seedUrl' | 'mode' | 'backfillKey'>
): string {
  return site.backfillKey && site.mode === 'site' ? hostOf(site.seedUrl) : hostAndPath(site.seedUrl)
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export function hostAndPath(url: string): string {
  try {
    const parsed = new URL(url)
    return `${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`
  } catch {
    return url
  }
}
