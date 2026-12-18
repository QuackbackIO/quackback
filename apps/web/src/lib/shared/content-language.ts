/**
 * Which language version of a piece of content a reader gets.
 *
 * One rule for every translated surface (help center articles, changelog
 * entries, feedback posts): the item's own text when it is written in the
 * page language, else its translation into the page language, else its own
 * text, marked so the page can label it with its language. Callers pass only
 * the translations a reader may see (published ones, or a visitor's cached
 * machine translations); drafts never reach this rule.
 *
 * Pure and dependency-free so server reads and client components agree.
 */

/** The bare BCP-47 primary subtag, lowercased ("pt-BR" -> "pt"). */
export function primaryLanguageSubtag(tag: string | null | undefined): string | null {
  if (!tag) return null
  const primary = tag.trim().split('-')[0]
  return primary ? primary.toLowerCase() : null
}

/**
 * Whether two language tags share a primary subtag, so region and script
 * variants count as one language. Two unset tags are never the same: there
 * is nothing to compare.
 */
export function sameLanguage(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = primaryLanguageSubtag(a)
  const pb = primaryLanguageSubtag(b)
  return pa !== null && pa === pb
}

/**
 * A detected language made as specific as what is known of the reader.
 * Detection names only a language ("zh", "pt"); when a tag the reader is known
 * to read (the language they chose, their Messenger's or their sign-in's) is a
 * variant of it ("zh-tw", "pt-br"), that variant says which script or variant
 * to write, so a Traditional Chinese reader is not sent Simplified Chinese.
 * The first matching tag wins; with none, the detected tag stands.
 */
export function detectedLanguageVariant(
  detected: string,
  known: ReadonlyArray<string | null | undefined>
): string {
  // A tag that already names a variant says which one; it is kept as it is.
  if (detected.includes('-')) return detected
  return known.find((tag): tag is string => sameLanguage(tag, detected)) ?? detected
}

/**
 * Whether content written in `content` reads as the page language `page`.
 * Tags that both carry a region or script must match whole, so Simplified
 * and Traditional Chinese stay apart. A bare tag on either side ("pt", as
 * language detection returns) matches any variant of its language.
 */
export function readsAsPageLanguage(
  content: string | null | undefined,
  page: string | null | undefined
): boolean {
  if (!content || !page) return false
  const a = content.trim().toLowerCase()
  const b = page.trim().toLowerCase()
  if (a === b) return true
  if (a.includes('-') && b.includes('-')) return false
  return sameLanguage(a, b)
}

/** The version a reader gets, and whether it is in the page language. */
export interface ContentVersionChoice<T> {
  version: T
  /** The language the chosen version is written in. */
  locale: string
  /**
   * True when no version is in the page language and the item's own text is
   * shown instead. The page labels it with its language and shows a notice.
   */
  fellBack: boolean
  /** True when the chosen version is a translation, not the item's own text. */
  translated: boolean
}

/**
 * The reader rule. `own` is the item's own text with its language;
 * `translations` are the versions a reader may see, each with its language.
 */
export function chooseContentVersion<T extends { locale: string }>(
  own: T,
  translations: readonly T[],
  pageLocale: string
): ContentVersionChoice<T> {
  if (readsAsPageLanguage(own.locale, pageLocale)) {
    return { version: own, locale: own.locale, fellBack: false, translated: false }
  }
  const exact = translations.find(
    (t) => t.locale.trim().toLowerCase() === pageLocale.trim().toLowerCase()
  )
  const match = exact ?? translations.find((t) => readsAsPageLanguage(t.locale, pageLocale))
  if (match) return { version: match, locale: match.locale, fellBack: false, translated: true }
  return { version: own, locale: own.locale, fellBack: true, translated: false }
}
