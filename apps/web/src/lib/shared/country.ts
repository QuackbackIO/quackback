/**
 * ISO-3166-1 alpha-2 country code formatting shared by any surface that
 * renders a raw country code (analytics breakdowns, the people directory).
 */

const regionNames = new Map<string, Intl.DisplayNames>()

function namesIn(locale: string): Intl.DisplayNames {
  let names = regionNames.get(locale)
  if (!names) {
    names = new Intl.DisplayNames([locale, 'en'], { type: 'region' })
    regionNames.set(locale, names)
  }
  return names
}

/**
 * Full country name for an ISO-3166-1 alpha-2 code in `locale` (English by
 * default), falling back to the code itself.
 */
export function countryName(code: string, locale = 'en'): string {
  try {
    return namesIn(locale).of(code.toUpperCase()) ?? code
  } catch {
    return code
  }
}

/** ISO-3166-1 alpha-2 code to its flag emoji (regional indicator pair). */
export function countryFlag(code: string): string {
  return String.fromCodePoint(...[...code.toUpperCase()].map((c) => 0x1f1e6 + c.charCodeAt(0) - 65))
}
