/**
 * What the Languages settings page shows: the languages the workspace offers
 * its customers, what is translated into them automatically, and the glossary
 * every translation uses.
 */
import { z } from 'zod'
import { SUPPORTED_LOCALES } from '@/lib/shared/i18n'

/** What can be translated automatically. */
export const AUTOMATIC_TRANSLATION_KINDS = [
  'articles',
  'changelog',
  'posts',
  'conversations',
] as const
export type AutomaticTranslationKind = (typeof AUTOMATIC_TRANSLATION_KINDS)[number]

export interface AutomaticTranslationState {
  on: boolean
  /** Why it cannot run: no AI model is set for it, or the plan lacks it. */
  blocked: 'no_model' | 'plan' | null
}

/** A glossary word. With no translations it is never translated. */
export const glossaryTermSchema = z
  .object({
    term: z.string().trim().min(1).max(100),
    /** The one way it is translated, by language. */
    translations: z
      .partialRecord(z.enum(SUPPORTED_LOCALES), z.string().trim().min(1).max(100))
      .default({}),
  })
  .strict()
export type GlossaryTerm = z.infer<typeof glossaryTermSchema>

/** The most terms a glossary holds. */
export const MAX_GLOSSARY_TERMS = 100

export const glossarySchema = z
  .array(glossaryTermSchema)
  .max(MAX_GLOSSARY_TERMS)
  .refine((terms) => new Set(terms.map((t) => t.term.toLowerCase())).size === terms.length, {
    message: 'Each term can be listed once',
  })

export interface SupportedLanguageView {
  language: string
  /** Translations waiting for a person to review. */
  toReview: { articles: number; changelog: number }
  /** Past the plan's limit after the grace: kept, but cannot be edited. */
  held: boolean
}

export interface LanguageSettingsView {
  defaultLanguage: string
  /** The other languages, in the order they were added. */
  languages: SupportedLanguageView[]
  /** The plan's limit over the whole list, the default language included. */
  limit: number | null
  automatic: Record<AutomaticTranslationKind, AutomaticTranslationState>
  glossary: GlossaryTerm[]
  /** Posts translated this month, shown while posts are translated. */
  postsTranslatedThisMonth: number
}
