/**
 * Formatting data the app ships for languages some browsers format wrongly.
 *
 * Chrome's ICU has no date, number or relative-time data for a few product
 * languages: it formats them in CLDR's root shape ("-5 h", "2026 M11 3") or
 * in English, so a page in one of them cannot hydrate to the server's text.
 * For these languages the server and every browser format with the same
 * CLDR data, the formatjs implementations with their locale data, instead of
 * each runtime's own: the server loads it all at start (./all.ts), and the
 * browser loads a language's data before it hydrates a page in it (the
 * client entry) or switches to it (useFormatDataLocale).
 */
import { formatsWithShippedData } from '../intl-calendar'

const LOADERS: Readonly<Record<string, () => Promise<unknown>>> = {
  bs: () => import('./bs'),
  mn: () => import('./mn'),
  uz: () => import('./uz'),
}

/** The languages that format with shipped data. */
export const SHIPPED_FORMAT_LANGUAGES: readonly string[] = Object.keys(LOADERS)

function languageOf(tag: string): string {
  return tag.toLowerCase().split(/[-_]/)[0]
}

/** Whether a page in `tag` can format now: its data is loaded, or it needs none. */
export function formatDataReady(tag: string): boolean {
  const language = languageOf(tag)
  return !Object.hasOwn(LOADERS, language) || formatsWithShippedData(language)
}

/** Loads the shipped formatting data for `tag`'s language, when it has some. */
export async function loadFormatData(tag: string): Promise<void> {
  if (formatDataReady(tag)) return
  await LOADERS[languageOf(tag)]()
}
