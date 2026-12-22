import { createHash } from 'node:crypto'
import type { z } from 'zod'
import type { AssistantWebsiteId, AssistantWebSourceId } from '@quackback/ids'
import { db, assistantWebSources as pages, and, eq, desc, lt } from '@/lib/server/db'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import type { AssistantAvailability } from '@/lib/shared/assistant/availability'
import * as service from '../assistant/web-source.service'
import { WebsiteReadError, WebPageAlreadyAddedError } from '../assistant/web-page-fetch'
import { listWebsiteDropNotices, dismissWebsiteDropNotice } from '../assistant/website-drop-notices'
import {
  aiCredentialPermissions,
  availabilityForNewItem,
  assertCredentialCanChangeAiItem,
} from './ai-knowledge'
import { validatedQuery } from './query'
import { parseTypeId } from './validation'
import type { ApiAuthContext } from './auth'
import {
  pageQuery,
  type addWebsiteBody,
  type pageToggle,
  type changeAvailability,
  type noticeChoice,
} from './ai-web-contract'

const siteId = (id: string) => parseTypeId<AssistantWebsiteId>(id, 'assistant_website')
const pageId = (id: string) => parseTypeId<AssistantWebSourceId>(id, 'assistant_web_source')
const held = (auth: ApiAuthContext) => aiCredentialPermissions(auth.permissions, auth.apiKey.scopes)
function authorize(auth: ApiAuthContext, next: AssistantAvailability | null = null) {
  const permissions = held(auth)
  assertCredentialCanChangeAiItem(permissions, null, next)
  return (before: AssistantAvailability) =>
    assertCredentialCanChangeAiItem(permissions, before, next)
}

// No page text, URL query strings, fragments or provider diagnostics in the API.
function pageUrl(value: string) {
  try {
    const parsed = new URL(value)
    return parsed.origin + parsed.pathname
  } catch {
    return null
  }
}
const columns = {
  id: pages.id,
  title: pages.title,
  websiteId: pages.websiteId,
  url: pages.url,
  enabled: pages.enabled,
  availableToAgent: pages.availableToAgent,
  availableToCopilot: pages.availableToCopilot,
  fetchedAt: pages.fetchedAt,
  failedAt: pages.failedAt,
  failureReason: pages.failureReason,
}
type Page = Pick<service.WebSourceListItem, keyof typeof columns>
function project({
  id,
  title,
  websiteId,
  url,
  enabled,
  availableToAgent,
  availableToCopilot,
  fetchedAt,
  failedAt,
  failureReason,
}: Page) {
  return {
    id,
    title,
    websiteId,
    url: pageUrl(url),
    enabled,
    availability: { agent: availableToAgent, copilot: availableToCopilot },
    fetchedAt,
    failedAt,
    failureReason,
  }
}

export async function listPages(url: URL) {
  const { websiteId, cursor, limit } = validatedQuery(url, pageQuery)
  const rows = await db
    .select(columns)
    .from(pages)
    .where(
      and(
        websiteId ? eq(pages.websiteId, siteId(websiteId)) : undefined,
        cursor ? lt(pages.id, pageId(cursor)) : undefined
      )
    )
    .orderBy(desc(pages.id))
    .limit(limit + 1)
  const data = rows.slice(0, limit).map(project)
  const hasMore = rows.length > limit
  return { data, pagination: { hasMore, cursor: hasMore ? data[data.length - 1]!.id : null } }
}

export async function togglePage(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof pageToggle>
) {
  return project(await service.setWebSourceEnabled(pageId(id), input.enabled, authorize(auth)))
}

type Sharing = z.infer<typeof changeAvailability>
export async function pageSharing(auth: ApiAuthContext, id: string, input: Sharing) {
  return project(
    await service.setWebSourceAvailability(
      pageId(id),
      input.availability,
      authorize(auth, input.availability)
    )
  )
}

export async function removePage(auth: ApiAuthContext, id: string) {
  await service.deleteWebSource(pageId(id), authorize(auth))
  return { id }
}

const noticeKey = (value: string) => createHash('sha256').update(value).digest('hex')
export async function listSites() {
  const [sites, notices] = await Promise.all([service.listWebsites(), listWebsiteDropNotices()])
  return {
    websites: sites.map(
      ({
        id,
        label,
        mode,
        pageCount,
        pageLimit,
        failedPages,
        lastSyncedAt,
        syncing,
        availability,
        createdAt,
      }) => ({
        id,
        label,
        mode,
        pageCount,
        pageLimit,
        failedPages: failedPages.map((p) => ({ ...p, url: pageUrl(p.url) })),
        lastSyncedAt,
        syncing,
        availability,
        createdAt,
      })
    ),
    notices: notices.map(({ id, site, holder }) => ({ notice: noticeKey(id), site, holder })),
  }
}

export async function dismissNotice(input: z.infer<typeof noticeChoice>) {
  const notice = (await listWebsiteDropNotices()).find(
    (item) => noticeKey(item.id) === input.notice
  )
  if (!notice) throw new NotFoundError('NOT_FOUND', 'The notice expired or was already dismissed.')
  await dismissWebsiteDropNotice(notice.id)
  return { dismissed: true }
}

export async function addSite(auth: ApiAuthContext, input: z.infer<typeof addWebsiteBody>) {
  const availability = availabilityForNewItem(held(auth), input.availability)
  authorize(auth, availability)
  try {
    const { websiteId, seedPage, queued } = await service.addWebsiteFromUrl({
      ...input,
      availability,
      createdById: auth.principalId,
    })
    return {
      websiteId,
      queued,
      seedPage: seedPage.websiteId === websiteId ? project(seedPage) : null,
    }
  } catch (err) {
    if (err instanceof WebsiteReadError)
      throw new ValidationError(
        'VALIDATION_ERROR',
        'Could not read that public page (' + err.reason + ').'
      )
    if (err instanceof WebPageAlreadyAddedError)
      throw new ConflictError('CONFLICT', 'Another website already owns this page.')
    throw err
  }
}

export async function syncSite(auth: ApiAuthContext, id: string) {
  return service.requestWebsiteSync(siteId(id), authorize(auth))
}
export async function siteSharing(auth: ApiAuthContext, id: string, input: Sharing) {
  await service.setWebsiteAvailability(
    siteId(id),
    input.availability,
    authorize(auth, input.availability)
  )
  return { id }
}
export async function removeSite(auth: ApiAuthContext, id: string) {
  await service.deleteWebsite(siteId(id), authorize(auth))
  return { id }
}
