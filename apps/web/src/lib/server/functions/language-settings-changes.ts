/** Server functions for changes on the Languages settings page. */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { glossaryTermSchema } from '@/lib/shared/language-settings-view'

const languageSchema = z.enum(SUPPORTED_LOCALES)

export const updateLanguageSettingsSchema = z
  .object({
    defaultLanguage: languageSchema.optional(),
    translateArticles: z.boolean().optional(),
    translateChangelog: z.boolean().optional(),
    translatePosts: z.boolean().optional(),
    translateConversations: z.boolean().optional(),
  })
  .refine((data) => Object.values(data).some((value) => value !== undefined), {
    message: 'Nothing to change',
  })

export const addLanguageFn = createServerFn({ method: 'POST' })
  .validator(z.object({ language: languageSchema }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const [{ addSupportedLanguage }, { getLanguageSettingsView }] = await Promise.all([
      import('@/lib/server/domains/settings/supported-languages.write'),
      import('@/lib/server/domains/settings/language-settings-view'),
    ])
    await addSupportedLanguage(data.language)
    return getLanguageSettingsView()
  })

export const removeLanguageFn = createServerFn({ method: 'POST' })
  .validator(z.object({ language: languageSchema }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const [{ removeSupportedLanguage }, { getLanguageSettingsView }] = await Promise.all([
      import('@/lib/server/domains/settings/supported-languages.write'),
      import('@/lib/server/domains/settings/language-settings-view'),
    ])
    await removeSupportedLanguage(data.language)
    return getLanguageSettingsView()
  })

export const updateLanguageSettingsFn = createServerFn({ method: 'POST' })
  .validator(updateLanguageSettingsSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const [{ updateLanguages }, { getLanguageSettingsView }] = await Promise.all([
      import('@/lib/server/domains/settings/supported-languages.write'),
      import('@/lib/server/domains/settings/language-settings-view'),
    ])
    await updateLanguages(data)
    return getLanguageSettingsView()
  })

export const saveGlossaryTermFn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      term: glossaryTermSchema,
      replaces: z.string().max(100).optional(),
      changedLanguages: z.array(languageSchema).max(SUPPORTED_LOCALES.length).optional(),
    })
  )
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const [{ saveGlossaryTerm }, { getLanguageSettingsView }] = await Promise.all([
      import('@/lib/server/domains/settings/supported-languages.write'),
      import('@/lib/server/domains/settings/language-settings-view'),
    ])
    const result = await saveGlossaryTerm(data.term, data.replaces, data.changedLanguages)
    return { ...(await getLanguageSettingsView()), result }
  })

export const removeGlossaryTermFn = createServerFn({ method: 'POST' })
  .validator(z.object({ term: z.string().max(100) }))
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const [{ removeGlossaryTerm }, { getLanguageSettingsView }] = await Promise.all([
      import('@/lib/server/domains/settings/supported-languages.write'),
      import('@/lib/server/domains/settings/language-settings-view'),
    ])
    await removeGlossaryTerm(data.term)
    return getLanguageSettingsView()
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
