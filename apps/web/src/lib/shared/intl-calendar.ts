/**
 * Dates and numbers use the Gregorian calendar and Latin digits (0-9) in
 * every language. Unicode CLDR gives some languages another default: Thai
 * dates count Buddhist years (2569 for 2026), Persian uses the Persian
 * calendar and Persian digits, and Bengali, Marathi and Nepali write native
 * digits. Runtimes also disagree on some of these defaults (an older ICU
 * writes Arabic with Arabic-Indic digits), and the server and the browser
 * must render the same text for a page to hydrate.
 *
 * {@link pinGregorianCalendar} wraps the `Intl` formatters and the
 * `toLocale*String` methods once per runtime, so every date and number, in
 * app code, in react-intl (including `#` in a plural) and in libraries,
 * asks for the Gregorian calendar and Latin digits for those languages. A
 * locale that names its own calendar or digits (`th-u-ca-buddhist`) keeps
 * them.
 */

/**
 * Languages whose CLDR default calendar or digits are not Gregorian and
 * Latin, in any region: Arabic, Persian, Urdu, Thai, and the languages of
 * India and Nepal. The formatting test fails for a product language that
 * needs to be here and is not.
 */
export const PINNED_LANGUAGES: ReadonlySet<string> = new Set([
  'ar',
  'fa',
  'ur',
  'th',
  'hi',
  'bn',
  'mr',
  'ne',
  'ta',
  'te',
  'gu',
  'kn',
  'ml',
  'pa',
  'or',
  'as',
])

const PIN = 'u-ca-gregory-nu-latn'

/** The tag with the Gregorian calendar and Latin digits when its language needs them. */
export function pinnedTag(tag: string): string {
  const lower = tag.toLowerCase()
  if (lower.includes('-u-') || lower.includes('@')) return tag
  return PINNED_LANGUAGES.has(lower.split(/[-_]/)[0]) ? `${tag}-${PIN}` : tag
}

const NATIVE = {
  DateTimeFormat: Intl.DateTimeFormat,
  NumberFormat: Intl.NumberFormat,
  RelativeTimeFormat: Intl.RelativeTimeFormat,
  dateToLocaleString: Date.prototype.toLocaleString,
  dateToLocaleDateString: Date.prototype.toLocaleDateString,
  dateToLocaleTimeString: Date.prototype.toLocaleTimeString,
  numberToLocaleString: Number.prototype.toLocaleString,
}

type Locales = string | Intl.Locale | readonly (string | Intl.Locale)[] | undefined

/** The runtime's own locale (the browser's language), for a formatter given none. */
const RUNTIME_DEFAULT = new NATIVE.DateTimeFormat().resolvedOptions().locale
const PINNED_DEFAULT = pinnedTag(RUNTIME_DEFAULT)

function pinnedLocales(locales: Locales): Locales {
  if (locales === undefined) return PINNED_DEFAULT === RUNTIME_DEFAULT ? undefined : PINNED_DEFAULT
  if (typeof locales === 'string') return pinnedTag(locales)
  if (locales instanceof Intl.Locale) return pinnedTag(locales.toString())
  return locales.map((locale) => pinnedTag(locale.toString()))
}

const INSTALLED = Symbol.for('quackback.intl.gregorianCalendar')

/** A formatter constructor that pins its locales, with or without `new`. */
function pinned<T extends object>(native: T): T {
  return new Proxy(native, {
    construct: (target, [locales, options]) =>
      Reflect.construct(target as never, [pinnedLocales(locales as Locales), options]),
    apply: (target, thisArg, [locales, options]) =>
      Reflect.apply(target as never, thisArg, [pinnedLocales(locales as Locales), options]),
  })
}

/**
 * Pins the Gregorian calendar and Latin digits for the languages that need
 * them, once per runtime. The server entry and the router call it before
 * anything formats.
 */
export function pinGregorianCalendar(): void {
  const scope = globalThis as unknown as Record<symbol, boolean>
  if (scope[INSTALLED]) return
  scope[INSTALLED] = true
  Intl.DateTimeFormat = pinned(NATIVE.DateTimeFormat)
  Intl.NumberFormat = pinned(NATIVE.NumberFormat)
  ;(Intl as { RelativeTimeFormat: typeof Intl.RelativeTimeFormat }).RelativeTimeFormat = pinned(
    NATIVE.RelativeTimeFormat
  )
  const dateMethod = (native: (...args: never[]) => string) =>
    function (this: Date, locales?: Locales, options?: Intl.DateTimeFormatOptions) {
      return Reflect.apply(native, this, [pinnedLocales(locales), options]) as string
    } as never
  Date.prototype.toLocaleString = dateMethod(NATIVE.dateToLocaleString)
  Date.prototype.toLocaleDateString = dateMethod(NATIVE.dateToLocaleDateString)
  Date.prototype.toLocaleTimeString = dateMethod(NATIVE.dateToLocaleTimeString)
  Number.prototype.toLocaleString = function (
    this: number,
    locales?: Locales,
    options?: Intl.NumberFormatOptions
  ) {
    return Reflect.apply(NATIVE.numberToLocaleString, this, [pinnedLocales(locales), options])
  } as never
}
