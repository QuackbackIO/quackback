/**
 * The workspace's languages as one settings area (REST settings API and MCP
 * get_settings / update_settings): the default language, the other supported
 * languages, what is translated into them automatically, the glossary, and
 * the words each language shows on its help center pages.
 */
import { z } from 'zod'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'
import { glossarySchema } from '@/lib/shared/language-settings-view'

const language = z.enum(SUPPORTED_LOCALES)

/**
 * The words an extra language shows on its help center pages. An empty title
 * or description shows the default language's.
 */
const pageLabelsSchema = z
  .object({
    language,
    homepageTitle: z.string().trim().max(200),
    homepageDescription: z.string().max(500),
    searchPlaceholder: z.string().max(200),
  })
  .strict()

/** A change to them. The words left out stay as they are. */
const pageLabelsPatchSchema = pageLabelsSchema.partial().required({ language: true })
export type LanguagePageLabelsPatch = z.infer<typeof pageLabelsPatchSchema>

export const languagesValueSchema = z.object({
  defaultLanguage: language,
  extraLanguages: z.array(language),
  pageLabels: z.array(pageLabelsSchema),
  translateArticles: z.boolean(),
  translateChangelog: z.boolean(),
  translatePosts: z.boolean(),
  translateConversations: z.boolean(),
  glossary: z.array(
    z.object({ term: z.string(), translations: z.partialRecord(language, z.string()) })
  ),
})

/**
 * A change to the languages area. Arrays replace: `extraLanguages` is the full
 * list and `glossary` every term; `pageLabels` holds only the words that change.
 */
export const languagesPatchSchema = z
  .object({
    defaultLanguage: language.optional(),
    extraLanguages: z.array(language).max(SUPPORTED_LOCALES.length).optional(),
    pageLabels: z.array(pageLabelsPatchSchema).max(SUPPORTED_LOCALES.length).optional(),
    translateArticles: z.boolean().optional(),
    translateChangelog: z.boolean().optional(),
    translatePosts: z.boolean().optional(),
    translateConversations: z.boolean().optional(),
    glossary: glossarySchema.optional(),
  })
  .strict()
export type LanguagesPatch = z.infer<typeof languagesPatchSchema>
