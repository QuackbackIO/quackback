/**
 * Server functions for the workspace's languages: the main language the team
 * writes in, used when a person has not chosen a language and their browser's
 * is not available, whether feedback posts are translated for readers, and the
 * languages changelog entries can have versions in.
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { glossarySchema, type LanguageSettingsView } from '@/lib/shared/language-settings-view'

const language = z.enum(SUPPORTED_LOCALES)

async function view(): Promise<LanguageSettingsView> {
  const { getLanguageConfig, getHelpCenterConfig } =
    await import('@/lib/server/domains/settings/settings.service')
  const [config, helpCenter] = await Promise.all([
    getLanguageConfig('fresh'),
    getHelpCenterConfig('fresh'),
  ])
  const state = (on: boolean) => ({ on, blocked: null })
  return {
    defaultLanguage: config.mainLanguage,
    languages: helpCenter.locales.additional.map((l) => ({
      language: l,
      toReview: 0,
      held: false,
    })),
    limit: null,
    automatic: {
      articles: state(helpCenter.autoTranslate.enabled),
      changelog: state(false),
      posts: state(config.translatePosts),
      conversations: state(false),
    },
    glossary: helpCenter.autoTranslate.protectedTerms.map((term) => ({ term, translations: {} })),
    postsTranslatedThisMonth: 0,
  }
}

export const getLanguageSettingsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  return view()
})

export const addLanguageFn = createServerFn({ method: 'POST' })
  .validator(z.object({ language }))
  .handler(async () => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    return view()
  })

export const removeLanguageFn = createServerFn({ method: 'POST' })
  .validator(z.object({ language }))
  .handler(async () => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    return view()
  })

export const updateLanguageSettingsSchema = z.object({
  defaultLanguage: language.optional(),
  translateArticles: z.boolean().optional(),
  translateChangelog: z.boolean().optional(),
  translatePosts: z.boolean().optional(),
  translateConversations: z.boolean().optional(),
})

export const updateLanguageSettingsFn = createServerFn({ method: 'POST' })
  .validator(updateLanguageSettingsSchema)
  .handler(async () => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    return view()
  })

export const updateGlossaryFn = createServerFn({ method: 'POST' })
  .validator(z.object({ glossary: glossarySchema }))
  .handler(async () => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    return view()
  })

/**
 * What changing the main language to `mainLanguage` would do to the help
 * center, for the confirmation before the change.
 */
export const previewMainLanguageChangeFn = createServerFn({ method: 'GET' })
  .validator(z.object({ mainLanguage: z.enum(SUPPORTED_LOCALES) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const [{ getLanguageConfig, getHelpCenterConfig }, { previewHelpCenterMainLanguage }, { db }] =
      await Promise.all([
        import('@/lib/server/domains/settings/settings.service'),
        import('@/lib/server/domains/help-center/help-center-main-language.service'),
        import('@/lib/server/db'),
      ])
    const [{ mainLanguage: from }, { locales }] = await Promise.all([
      getLanguageConfig('fresh'),
      getHelpCenterConfig('fresh'),
    ])
    return previewHelpCenterMainLanguage(db, {
      from,
      to: data.mainLanguage,
      toIsExtraLanguage: locales.additional.includes(data.mainLanguage),
    })
  })
