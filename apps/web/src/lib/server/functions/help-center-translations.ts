/**
 * Server Functions for Help Center article/category translations (domains/languages §2)
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  upsertArticleTranslationSchema,
  setArticleTranslationStatusSchema,
  deleteArticleTranslationSchema,
  upsertCategoryTranslationSchema,
  deleteCategoryTranslationSchema,
} from '@/lib/shared/schemas/help-center'
import {
  listArticleTranslations,
  getArticleTranslationStatuses,
  upsertArticleTranslation,
  setArticleTranslationStatus,
  deleteArticleTranslation,
  listCategoryTranslations,
  getCategoryTranslationStatuses,
  upsertCategoryTranslation,
  deleteCategoryTranslation,
  getArticleLocale,
  getCategoryLocale,
  translatableLocales,
  assertNotOwnLanguage,
} from '@/lib/server/domains/help-center/help-center-translations.service'
import { getHelpCenterConfig } from '@/lib/server/domains/settings/settings.service'
import { assertHelpCenterLocaleEditable } from '@/lib/server/domains/plan-limits/plan-limits.locales'
import type { KbArticleId, KbCategoryId, PrincipalId } from '@quackback/ids'

// ============================================================================
// Article translations
// ============================================================================

export const listArticleTranslationsFn = createServerFn({ method: 'GET' })
  .validator(z.object({ articleId: z.string().min(1) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    return listArticleTranslations(data.articleId as KbArticleId)
  })

/**
 * Status pill per language the article can be translated into (the help
 * center's languages less its own), for the editor's locale switcher.
 */
export const getArticleTranslationStatusesFn = createServerFn({ method: 'GET' })
  .validator(z.object({ articleId: z.string().min(1) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    const [{ listPausedTranslationLocales }, { listFailedTranslationLocales }] = await Promise.all([
      import('@/lib/server/domains/help-center/help-center-translate-queue'),
      import('@/lib/server/domains/help-center/help-center-translation-failures'),
    ])
    const [config, pausedLocales, failedLocales, own] = await Promise.all([
      getHelpCenterConfig(),
      listPausedTranslationLocales(data.articleId),
      listFailedTranslationLocales(data.articleId),
      getArticleLocale(data.articleId as KbArticleId),
    ])
    return getArticleTranslationStatuses(
      data.articleId as KbArticleId,
      translatableLocales(config.locales, own),
      pausedLocales,
      failedLocales
    )
  })

export const upsertArticleTranslationFn = createServerFn({ method: 'POST' })
  .validator(upsertArticleTranslationSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    await assertHelpCenterLocaleEditable(data.locale)
    assertNotOwnLanguage(await getArticleLocale(data.articleId as KbArticleId), data.locale)
    return upsertArticleTranslation(
      { ...data, articleId: data.articleId as KbArticleId },
      { writerPrincipalId: auth.principal.id as PrincipalId }
    )
  })

export const setArticleTranslationStatusFn = createServerFn({ method: 'POST' })
  .validator(setArticleTranslationStatusSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    await assertHelpCenterLocaleEditable(data.locale)
    assertNotOwnLanguage(await getArticleLocale(data.articleId as KbArticleId), data.locale)
    return setArticleTranslationStatus(data.articleId as KbArticleId, data.locale, data.status)
  })

export const deleteArticleTranslationFn = createServerFn({ method: 'POST' })
  .validator(deleteArticleTranslationSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    await assertHelpCenterLocaleEditable(data.locale)
    await deleteArticleTranslation(data.articleId as KbArticleId, data.locale)
    return { success: true }
  })

// ============================================================================
// Category translations
// ============================================================================

export const listCategoryTranslationsFn = createServerFn({ method: 'GET' })
  .validator(z.object({ categoryId: z.string().min(1) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    return listCategoryTranslations(data.categoryId as KbCategoryId)
  })

export const getCategoryTranslationStatusesFn = createServerFn({ method: 'GET' })
  .validator(z.object({ categoryId: z.string().min(1) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    const [config, own] = await Promise.all([
      getHelpCenterConfig(),
      getCategoryLocale(data.categoryId as KbCategoryId),
    ])
    return getCategoryTranslationStatuses(
      data.categoryId as KbCategoryId,
      translatableLocales(config.locales, own)
    )
  })

export const upsertCategoryTranslationFn = createServerFn({ method: 'POST' })
  .validator(upsertCategoryTranslationSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    await assertHelpCenterLocaleEditable(data.locale)
    assertNotOwnLanguage(await getCategoryLocale(data.categoryId as KbCategoryId), data.locale)
    return upsertCategoryTranslation({ ...data, categoryId: data.categoryId as KbCategoryId })
  })

export const deleteCategoryTranslationFn = createServerFn({ method: 'POST' })
  .validator(deleteCategoryTranslationSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    await assertHelpCenterLocaleEditable(data.locale)
    await deleteCategoryTranslation(data.categoryId as KbCategoryId, data.locale)
    return { success: true }
  })
