import { z } from 'zod'
import type { BoardId, ChangelogId, KbArticleId, KbCategoryId } from '@quackback/ids'
import { activeSegments, label } from './content-targets'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { isFeatureEnabled } from '../settings/settings.service'
import {
  getArticleById,
  getCategoryById,
  restoreArticle,
  restoreCategory,
} from '../help-center/help-center.service'
import { listArticleFeedbackReasons } from '../help-center/help-center.article-feedback.service'
import { listArticlePerformance } from '../help-center/help-center.article-performance.query'
import { listTopSearchTerms } from '../help-center/help-center.search-analytics'
import { getArticleTranslationChanges } from '../help-center/help-center-translation-versions.service'
import {
  parseTranslationLocale,
  listArticleTranslationSummaries,
  setArticleLanguageStatus,
} from '../help-center/help-center-translation-api'
import { listCategoryTranslations } from '../help-center/help-center-translations.service'
import {
  listChangelogCategories,
  createChangelogCategory,
  updateChangelogCategory,
  deleteChangelogCategory,
  reorderChangelogCategories,
} from '../changelog/changelog-category.service'
import { listTopViewedChangelogs, searchShippedPosts } from '../changelog/changelog.query'
import { previewChangelogEmailAudience } from '../changelog/changelog-email-audience'
import {
  setChangelogLanguageStatus,
  parseChangelogLocale,
} from '../changelog/changelog-translation-api'
import {
  type translationStatus,
  type changelogLabelCreate,
  type changelogLabelPatch,
  type labelOrder,
  publishingLimit,
  performanceLimit,
  searchTermQuery,
  shippedQuery,
  audienceQuery,
} from './publishing-contract'
import type { ApiAuthContext } from './auth'
import { parseTypeId, parseOptionalTypeId } from './validation'

function query<T>(url: URL, schema: z.ZodType<T>) {
  const raw = Object.fromEntries(
    Array.from(url.searchParams, ([key, value]) => [
      key,
      key === 'limit' || key === 'days' ? Number(value) : value,
    ])
  )
  const data = schema.safeParse(raw)
  if (!data.success)
    throw new ValidationError('VALIDATION_ERROR', 'Check the parameters for this report.')
  return data.data
}
const article = (id: string) => parseTypeId<KbArticleId>(id, 'article', 'article ID')
const category = (id: string) => parseTypeId<KbCategoryId>(id, 'kb_category', 'category ID')
const entry = (id: string) => parseTypeId<ChangelogId>(id, 'changelog', 'entry ID')
async function help() {
  if (!(await isFeatureEnabled('helpCenter')))
    throw new NotFoundError('NOT_FOUND', 'Help center not found')
}
export async function recoverArticle(id: string) {
  await help()
  const restored = await restoreArticle(article(id))
  return { id: restored.id, restored: true, publishedAt: restored.publishedAt }
}
export async function recoverCategory(id: string) {
  await help()
  const restored = await restoreCategory(category(id))
  return { id: restored.id, restored: true, isPublic: restored.isPublic }
}
export async function articlePerformance(url: URL) {
  await help()
  return listArticlePerformance(query(url, performanceLimit).limit)
}
export async function searches(url: URL) {
  await help()
  return listTopSearchTerms(query(url, searchTermQuery))
}
export async function reasons(id: string, url: URL) {
  await help()
  const row = await getArticleById(article(id))
  const reasons = await listArticleFeedbackReasons(row.id, query(url, publishingLimit).limit)
  return reasons.map(({ id, reason, createdAt }) => ({ id, reason, createdAt }))
}
export async function translations(id: string) {
  await help()
  const a = await getArticleById(article(id))
  return listArticleTranslationSummaries(a.id, a.textRevision, { includeDrafts: true })
}
export async function categoryTranslations(id: string) {
  await help()
  const c = await getCategoryById(category(id))
  const rows = await listCategoryTranslations(c.id)
  return rows.map(({ locale, name, description, updatedAt }) => ({
    locale,
    name,
    description,
    updatedAt,
  }))
}
export async function changes(id: string, locale: string) {
  await help()
  return getArticleTranslationChanges(article(id), parseTranslationLocale(locale))
}
export async function articleStatus(
  id: string,
  locale: string,
  input: z.infer<typeof translationStatus>
) {
  await help()
  return setArticleLanguageStatus(article(id), parseTranslationLocale(locale), input.status)
}

export function entryStatus(id: string, locale: string, input: z.infer<typeof translationStatus>) {
  return setChangelogLanguageStatus(entry(id), parseChangelogLocale(locale), input.status)
}
export const releaseLabels = listChangelogCategories
export async function createLabel(input: z.infer<typeof changelogLabelCreate>) {
  return createChangelogCategory({ ...input, segmentIds: await activeSegments(input.segmentIds) })
}
export async function editLabel(id: string, input: z.infer<typeof changelogLabelPatch>) {
  return updateChangelogCategory(label(id), {
    ...input,
    segmentIds: await activeSegments(input.segmentIds),
  })
}
export async function deleteLabel(id: string) {
  const key = label(id)
  await deleteChangelogCategory(key)
  return { id: key, deleted: true }
}
export async function orderLabels(input: z.infer<typeof labelOrder>) {
  const ids = input.ids.map(label)
  if (new Set(ids).size !== ids.length)
    throw new ValidationError('VALIDATION_ERROR', 'Choose each label once')
  await reorderChangelogCategories(ids)
  return { ids }
}
export async function emailAudience(auth: ApiAuthContext, id: string, url: URL) {
  const { segmentIds } = query(url, audienceQuery)
  const values = segmentIds === undefined ? undefined : segmentIds.split(',')
  if (values && values.length > 50)
    throw new ValidationError('VALIDATION_ERROR', 'Choose up to 50 segments')
  return previewChangelogEmailAudience(entry(id), auth.principalId, {
    segmentIds: await activeSegments(values),
  })
}
export const top = (url: URL) => listTopViewedChangelogs(query(url, publishingLimit))
export function shipped(url: URL) {
  const { boardId, search, limit } = query(url, shippedQuery)
  return searchShippedPosts({
    boardId: parseOptionalTypeId<BoardId>(boardId, 'board', 'board ID'),
    query: search,
    limit,
  })
}
