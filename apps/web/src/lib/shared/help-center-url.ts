import { DEFAULT_LOCALE, matchAcceptLanguage, normalizeLocale, type SupportedLocale } from './i18n'

/** Sticky manual override so browser-detect doesn't fight an explicit choice. */
export const HC_LOCALE_COOKIE = 'hc_locale'

/**
 * Join a public numeric id and slug as `{urlId}-{slug}`.
 */
export function formatHcIdSlug(urlId: number, slug: string): string {
  const trimmed = slug.replace(/^-+|-+$/g, '')
  return trimmed ? `${urlId}-${trimmed}` : String(urlId)
}

/**
 * Split an `{urlId}-{slug}` path param. Returns null for a legacy category
 * slug like `getting-started`.
 */
export function parseHcIdSlug(param: string): { urlId: number; slug: string } | null {
  const hyphen = param.indexOf('-')
  const key = hyphen === -1 ? param : param.slice(0, hyphen)
  if (!/^[1-9]\d*$/.test(key)) return null
  const urlId = Number(key)
  if (!Number.isSafeInteger(urlId)) return null
  return { urlId, slug: hyphen === -1 ? '' : param.slice(hyphen + 1) }
}

/**
 * The language a `/hc/{locale}/...` address names, or null for any other path.
 * A help center page in a language reads in that language, whatever the
 * browser asks for. The route itself rejects a language the help center does
 * not offer.
 */
export function hcPathLocale(pathname: string): SupportedLocale | null {
  const match = /^\/hc\/([A-Za-z]{2,3}(?:-[A-Za-z]{2,4})?)(?:\/|$)/.exec(pathname)
  return match ? normalizeLocale(match[1]) : null
}

/** Public article URL: `/hc/{locale}/articles/{urlId}-{slug}`. */
export function hcArticlePath(opts: { locale: string; urlId: number; slug: string }): string {
  return `/hc/${opts.locale}/articles/${formatHcIdSlug(opts.urlId, opts.slug)}`
}

/** Public collection URL: `/hc/{locale}/collections/{urlId}-{slug}`. */
export function hcCollectionPath(opts: { locale: string; urlId: number; slug: string }): string {
  return `/hc/${opts.locale}/collections/${formatHcIdSlug(opts.urlId, opts.slug)}`
}

/**
 * Build an /hc path for a given locale from its canonical (unprefixed) form.
 * The homepage stays unprefixed for the default locale (`/hc`); every other
 * path — including default-locale articles and collections — carries the
 * locale (`/hc/en/articles/...`).
 */
export function localizedHcPath(
  locale: string,
  path: string,
  mainLanguage: string = DEFAULT_LOCALE
): string {
  const isHome = path === '/hc' || path === '/hc/'
  if (isHome) return locale === mainLanguage ? '/hc' : `/hc/${locale}`
  const rest = path.replace(/^\/hc/, '')
  return `/hc/${locale}${rest}`
}

/**
 * Inverse of {@link localizedHcPath}: given an actual /hc/* pathname and the
 * set of enabled additional locales, recover which locale it's in and the
 * canonical (unprefixed) path. A first segment that isn't an enabled locale
 * is treated as main-language content (so `/hc/categories/x` is never
 * mistaken for locale "categories").
 */
export function parseHcLocalePath(
  pathname: string,
  enabledLocales: string[],
  mainLanguage: string = DEFAULT_LOCALE
): { locale: string; canonicalPath: string } {
  const match = /^\/hc\/([^/]+)(\/.*)?$/.exec(pathname)
  if (match && enabledLocales.includes(match[1])) {
    return { locale: match[1], canonicalPath: `/hc${match[2] ?? ''}` }
  }
  return { locale: mainLanguage, canonicalPath: pathname }
}

/**
 * Browser-detect + manual-override resolution for the bare `/hc` entry
 * point (domains/languages §2). A manual choice (the `hc_locale` cookie,
 * set by the switcher) always wins, including an explicit choice to stay on
 * the default locale. Next comes the language a signed-in person chose in
 * Preferences (`chosenLocale`): it opens its own home when the help center
 * offers it, and otherwise keeps the person on the default-locale homepage,
 * never sending them on by the browser. Visitors with neither fall back to
 * Accept-Language detection, unless the workspace shows its main language to
 * every visitor (`mainForEveryone`): that setting takes the browser's place,
 * so the browser language sends nobody elsewhere. Returns null when the
 * visitor should stay on the default-locale homepage.
 */
export function resolveHcLandingLocale(params: {
  cookieLocale: string | null
  chosenLocale?: string | null
  acceptLanguage: string | null
  enabledAdditionalLocales: string[]
  defaultLocale: string
  mainForEveryone?: boolean
}): string | null {
  const { cookieLocale, chosenLocale, acceptLanguage, enabledAdditionalLocales, defaultLocale } =
    params
  if (enabledAdditionalLocales.length === 0) return null

  for (const choice of [cookieLocale, chosenLocale]) {
    if (!choice) continue
    if (choice === defaultLocale) return null
    return enabledAdditionalLocales.includes(choice) ? choice : null
  }
  if (params.mainForEveryone) return null

  const detected = matchAcceptLanguage(acceptLanguage)
  if (detected && detected !== defaultLocale && enabledAdditionalLocales.includes(detected)) {
    return detected
  }
  return null
}
