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

export const updateLanguageSettingsSchema = z
  .object({
    mainLanguage: z.enum(SUPPORTED_LOCALES).optional(),
    translatePosts: z.boolean().optional(),
    changelogLanguages: z.array(z.enum(SUPPORTED_LOCALES)).max(SUPPORTED_LOCALES.length).optional(),
  })
  .refine(
    (data) =>
      data.mainLanguage !== undefined ||
      data.translatePosts !== undefined ||
      data.changelogLanguages !== undefined,
    { message: 'Nothing to change' }
  )

export const getLanguageSettingsFn = createServerFn({ method: 'GET' }).handler(async () => {
  await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  const { getLanguageConfig } = await import('@/lib/server/domains/settings/settings.service')
  return getLanguageConfig('fresh')
})

export const updateLanguageSettingsFn = createServerFn({ method: 'POST' })
  .validator(updateLanguageSettingsSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { updateLanguageConfig } = await import('@/lib/server/domains/settings/settings.service')
    return updateLanguageConfig(data)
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

/**
 * Whether feedback post translation can be turned on (an AI model is set for
 * it), and, while it is on, how many posts it translated this month, for the
 * Language card.
 */
export const getPostTranslationStatusFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<{ aiAvailable: boolean; translatedThisMonth: number }> => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const [{ translationModelFor }, { getLanguageConfig }] = await Promise.all([
      import('@/lib/server/domains/ai/translate-call'),
      import('@/lib/server/domains/settings/settings.service'),
    ])
    const aiAvailable = translationModelFor('postTranslation') !== null
    if (!(await getLanguageConfig()).translatePosts) return { aiAvailable, translatedThisMonth: 0 }
    const { countPostsTranslatedThisMonth } =
      await import('@/lib/server/domains/posts/post-translation.limits')
    return { aiAvailable, translatedThisMonth: await countPostsTranslatedThisMonth() }
  }
)
