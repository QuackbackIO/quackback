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
 *
 * The same wrappers send a language to formatters the app ships when the
 * browser's own data for it is missing or partial ({@link registerShippedFormatters},
 * {@link formatWithShippedData}, and lib/shared/intl-data, which loads the data).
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
  ListFormat: Intl.ListFormat,
  dateToLocaleString: Date.prototype.toLocaleString,
  dateToLocaleDateString: Date.prototype.toLocaleDateString,
  dateToLocaleTimeString: Date.prototype.toLocaleTimeString,
  numberToLocaleString: Number.prototype.toLocaleString,
}

type Locales = string | Intl.Locale | readonly (string | Intl.Locale)[] | undefined

/** The runtime's own locale (the browser's language), for a formatter given none. */
const RUNTIME_DEFAULT = new NATIVE.DateTimeFormat().resolvedOptions().locale

/** The runtime's own time zone (the viewer's, in the browser). */
export const RUNTIME_TIME_ZONE = new NATIVE.DateTimeFormat().resolvedOptions().timeZone
const PINNED_DEFAULT = pinnedTag(RUNTIME_DEFAULT)

function pinnedLocales(locales: Locales): Locales {
  if (locales === undefined) return PINNED_DEFAULT === RUNTIME_DEFAULT ? undefined : PINNED_DEFAULT
  if (typeof locales === 'string') return pinnedTag(locales)
  if (locales instanceof Intl.Locale) return pinnedTag(locales.toString())
  return locales.map((locale) => pinnedTag(locale.toString()))
}

const INSTALLED = Symbol.for('quackback.intl.gregorianCalendar')

/** The formatters a page can route to shipped data. */
export type FormatterName = 'DateTimeFormat' | 'NumberFormat' | 'RelativeTimeFormat' | 'ListFormat'

/** A formatter class that takes CLDR data at run time (the formatjs implementations). */
interface ShippedFormatter {
  new (locales?: Locales, options?: object): object
  supportedLocalesOf(locales: Locales, options?: object): string[]
}

const SHIPPED: Partial<Record<FormatterName, ShippedFormatter>> = {}
/** Languages whose dates, numbers, relative times and lists use {@link SHIPPED}. */
const SHIPPED_LANGUAGES = new Set<string>()

/**
 * Data handed to a global constructor's hook (`__addLocaleData`,
 * `__addTZData`) before its class was registered: a bundler may evaluate the
 * data modules first, in the library chunk they share with the classes.
 */
const PENDING: [FormatterName, string, unknown[]][] = []

/** Where a data module leaves its data when the global constructor has no hook. */
const DATA_QUEUES: Record<FormatterName, string> = {
  DateTimeFormat: '__FORMATJS_DATETIMEFORMAT_DATA__',
  NumberFormat: '__FORMATJS_NUMBERFORMAT_DATA__',
  RelativeTimeFormat: '__FORMATJS_RELATIVETIMEFORMAT_DATA__',
  ListFormat: '__FORMATJS_LISTFORMAT_DATA__',
}

function callHook(name: FormatterName, hook: string, args: unknown[]): void {
  const shipped = SHIPPED[name] as unknown as Record<string, (...data: unknown[]) => void>
  shipped[hook].apply(shipped, args)
}

/**
 * Registers the formatter classes that format a language with the app's
 * own data. Their data modules register through the global constructors
 * (`Intl.NumberFormat.__addLocaleData`), which reach these classes, in
 * whichever order the two load.
 */
export function registerShippedFormatters(classes: Record<FormatterName, unknown>): void {
  Object.assign(SHIPPED, classes)
  for (const [name, hook, args] of PENDING.splice(0)) callHook(name, hook, args)
  const scope = globalThis as unknown as Record<string, unknown[] | undefined>
  for (const [name, queue] of Object.entries(DATA_QUEUES) as [FormatterName, string][]) {
    const queued = scope[queue]
    if (queued?.length) callHook(name, '__addLocaleData', queued.splice(0))
  }
}

/** Formats `language` with the registered classes from now on; its data must be loaded. */
export function formatWithShippedData(language: string): void {
  SHIPPED_LANGUAGES.add(language)
}

/** Whether `language` formats with the registered classes. */
export function formatsWithShippedData(language: string): boolean {
  return SHIPPED_LANGUAGES.has(language)
}

function languageOfTag(tag: string): string {
  return tag.toLowerCase().split(/[-_]/)[0]
}

/** The shipped class for the language a formatter asks for first, if it has one. */
function shippedFor(name: FormatterName, locales: Locales): ShippedFormatter | undefined {
  if (SHIPPED_LANGUAGES.size === 0) return undefined
  const first =
    locales === undefined
      ? RUNTIME_DEFAULT
      : typeof locales === 'string' || locales instanceof Intl.Locale
        ? locales
        : locales[0]
  if (first === undefined) return undefined
  return SHIPPED_LANGUAGES.has(languageOfTag(first.toString())) ? SHIPPED[name] : undefined
}

/**
 * A formatter constructor that pins its locales, with or without `new`, and
 * hands a shipped-data language to its shipped class.
 */
function pinned<T extends object>(native: T, name: FormatterName): T {
  return new Proxy(native, {
    construct: (target, [locales, options]) => {
      const shipped = shippedFor(name, locales as Locales)
      if (shipped) return new shipped(locales as Locales, options as object)
      return Reflect.construct(target as never, [pinnedLocales(locales as Locales), options])
    },
    apply: (target, thisArg, [locales, options]) => {
      const shipped = shippedFor(name, locales as Locales)
      if (shipped) return new shipped(locales as Locales, options as object)
      return Reflect.apply(target as never, thisArg, [pinnedLocales(locales as Locales), options])
    },
    get: (target, property, receiver) => {
      const shipped = SHIPPED[name]
      if (property === 'supportedLocalesOf') {
        return (locales: Locales, options?: object) => {
          const supported = (target as unknown as ShippedFormatter).supportedLocalesOf(
            locales,
            options
          )
          if (!shipped || SHIPPED_LANGUAGES.size === 0) return supported
          const extra = shipped
            .supportedLocalesOf(locales, options)
            .filter((tag) => SHIPPED_LANGUAGES.has(languageOfTag(tag)) && !supported.includes(tag))
          return [...supported, ...extra]
        }
      }
      // The data modules' hooks (`__addLocaleData`, `__addTZData`) reach the
      // shipped class, or wait for it.
      if (!shipped && typeof property === 'string' && property.startsWith('__add')) {
        return (...args: unknown[]) => {
          if (SHIPPED[name]) callHook(name, property, args)
          else PENDING.push([name, property, args])
        }
      }
      if (shipped && typeof property === 'string' && property.startsWith('__')) {
        const value = (shipped as unknown as Record<string, unknown>)[property]
        return typeof value === 'function' ? value.bind(shipped) : value
      }
      return Reflect.get(target, property, receiver)
    },
  })
}

type DateFields = 'date' | 'time' | 'any'

/**
 * The options `toLocale*String` gives a date formatter: the date, the time,
 * or both, numeric, when the caller asked for none of them (ECMA-402
 * ToDateTimeOptions).
 */
function dateOptions(
  options: Intl.DateTimeFormatOptions | undefined,
  required: DateFields,
  defaults: 'date' | 'time' | 'all'
): Intl.DateTimeFormatOptions {
  const out: Intl.DateTimeFormatOptions = { ...options }
  if (out.dateStyle || out.timeStyle) return out
  const has = (keys: (keyof Intl.DateTimeFormatOptions)[]) =>
    keys.some((key) => out[key] !== undefined)
  const hasDate = has(['weekday', 'year', 'month', 'day'])
  const hasTime = has(['dayPeriod', 'hour', 'minute', 'second', 'fractionalSecondDigits'])
  const given = required === 'date' ? hasDate : required === 'time' ? hasTime : hasDate || hasTime
  if (given) return out
  if (defaults !== 'time') Object.assign(out, { year: 'numeric', month: 'numeric', day: 'numeric' })
  if (defaults !== 'date')
    Object.assign(out, { hour: 'numeric', minute: 'numeric', second: 'numeric' })
  return out
}

/**
 * Pins the Gregorian calendar and Latin digits for the languages that need
 * them, once per runtime.
 */
export function pinGregorianCalendar(): void {
  const scope = globalThis as unknown as Record<symbol, boolean>
  if (scope[INSTALLED]) return
  scope[INSTALLED] = true
  Intl.DateTimeFormat = pinned(NATIVE.DateTimeFormat, 'DateTimeFormat')
  Intl.NumberFormat = pinned(NATIVE.NumberFormat, 'NumberFormat')
  ;(Intl as { RelativeTimeFormat: typeof Intl.RelativeTimeFormat }).RelativeTimeFormat = pinned(
    NATIVE.RelativeTimeFormat,
    'RelativeTimeFormat'
  )
  ;(Intl as { ListFormat: typeof Intl.ListFormat }).ListFormat = pinned(
    NATIVE.ListFormat,
    'ListFormat'
  )
  const dateMethod = (
    native: (...args: never[]) => string,
    required: DateFields,
    defaults: 'date' | 'time' | 'all'
  ) =>
    function (this: Date, locales?: Locales, options?: Intl.DateTimeFormatOptions) {
      if (shippedFor('DateTimeFormat', locales)) {
        return new Intl.DateTimeFormat(locales, dateOptions(options, required, defaults)).format(
          this
        )
      }
      return Reflect.apply(native, this, [pinnedLocales(locales), options]) as string
    } as never
  Date.prototype.toLocaleString = dateMethod(NATIVE.dateToLocaleString, 'any', 'all')
  Date.prototype.toLocaleDateString = dateMethod(NATIVE.dateToLocaleDateString, 'date', 'date')
  Date.prototype.toLocaleTimeString = dateMethod(NATIVE.dateToLocaleTimeString, 'time', 'time')
  Number.prototype.toLocaleString = function (
    this: number,
    locales?: Locales,
    options?: Intl.NumberFormatOptions
  ) {
    if (shippedFor('NumberFormat', locales)) {
      return new Intl.NumberFormat(locales, options).format(Number(this))
    }
    return Reflect.apply(NATIVE.numberToLocaleString, this, [pinnedLocales(locales), options])
  } as never
}

// Register the data hooks as this shared module loads. A production bundle
// can evaluate the FormatJS data before the entry module's body runs.
// Unlike locale data, a time zone table loaded without its hook is lost.
pinGregorianCalendar()
