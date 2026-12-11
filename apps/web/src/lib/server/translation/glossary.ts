/**
 * The workspace's glossary in a translation prompt: the words never
 * translated, and the words always translated one way.
 */
import {
  getTranslationGlossary,
  type TranslationGlossary,
} from '@/lib/server/domains/settings/supported-languages'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'translation-glossary' })

export type { TranslationGlossary }

export const EMPTY_GLOSSARY: TranslationGlossary = { protectedTerms: [], fixedTranslations: [] }

/** The glossary for translations into `locale`. Empty when it cannot be read: a translation never fails on it. */
export async function glossaryFor(locale: string): Promise<TranslationGlossary> {
  try {
    return await getTranslationGlossary(locale)
  } catch (err) {
    log.warn({ err, locale }, 'glossary unreadable; translating without it')
    return EMPTY_GLOSSARY
  }
}

/** The glossary's instructions, to follow a prompt's own; '' when it is empty. */
export function glossaryPromptLines(glossary: TranslationGlossary): string {
  const protectedLine =
    glossary.protectedTerms.length > 0
      ? `\n\nNever translate these terms; keep them exactly as written: ${glossary.protectedTerms.join(', ')}.`
      : ''
  const fixed = glossary.fixedTranslations.filter((t) => t.term && t.translation)
  const fixedLine =
    fixed.length > 0
      ? `\n\nAlways translate these terms exactly this way:\n${fixed.map((t) => `- ${t.term} -> ${t.translation}`).join('\n')}`
      : ''
  return protectedLine + fixedLine
}

/**
 * The glossary's part of a cached translation's source hash. Undefined when
 * it is empty, so JSON drops it and translations made without one stay valid.
 */
export function glossaryHashPart(glossary: TranslationGlossary): string | undefined {
  return glossaryPromptLines(glossary) || undefined
}
