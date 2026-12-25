import type { IntlShape } from 'react-intl'
import type { SupportedLocale } from './i18n'

/**
 * One row per product language: everything the app knows about a language
 * apart from its catalogue. Lists of languages elsewhere (pickers, prompts,
 * API text, the generated name keys) derive from this table.
 *
 * The codes themselves stay in `SUPPORTED_LOCALES` (i18n.ts), which every
 * page loads; this table carries names and is only loaded where a list of
 * languages is shown. See docs/translating.md, "Add a language".
 */
export interface Language {
  /** The product's code, as in `SUPPORTED_LOCALES`. */
  code: SupportedLocale
  /** Its name in itself, for a person who cannot read the page's language. */
  own: string
  /** Its name in English: en.json's name keys, English pickers and model prompts. */
  english: string
  /** The BCP 47 tag the Unicode CLDR data knows it by, for generated names. */
  cldr: string
  /** The ISO 15924 script its text is written in. */
  script: string
  /** Its writing direction; agrees with `isRtlLocale`. */
  dir: 'ltr' | 'rtl'
  /**
   * The Postgres text-search config its help center articles are indexed
   * with; agrees with `regconfigForLocale` (packages/db), which drives the
   * search columns' migration. `simple` (words as written) for a language
   * with no stemmer.
   */
  regconfig: string
  /**
   * How help center keyword search matches it: `words` for a language that
   * puts spaces between words, `substring` for one that does not (Chinese,
   * Japanese, Thai), where a word is found anywhere inside the text.
   */
  search: 'words' | 'substring'
}

/**
 * The table. Rows are in the order languages were added; pickers sort them
 * (see {@link pickerLanguages}). A new language appends its row at the end.
 */
export const LANGUAGES: { readonly [code in SupportedLocale]: Language } = {
  en: {
    code: 'en',
    own: 'English',
    english: 'English',
    cldr: 'en',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'english',
    search: 'words',
  },
  de: {
    code: 'de',
    own: 'Deutsch',
    english: 'German',
    cldr: 'de',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'german',
    search: 'words',
  },
  fr: {
    code: 'fr',
    own: 'Français',
    english: 'French',
    cldr: 'fr',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'french',
    search: 'words',
  },
  es: {
    code: 'es',
    own: 'Español',
    english: 'Spanish',
    cldr: 'es',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'spanish',
    search: 'words',
  },
  ar: {
    code: 'ar',
    own: 'العربية',
    english: 'Arabic',
    cldr: 'ar',
    script: 'Arab',
    dir: 'rtl',
    regconfig: 'arabic',
    search: 'words',
  },
  ru: {
    code: 'ru',
    own: 'Русский',
    english: 'Russian',
    cldr: 'ru',
    script: 'Cyrl',
    dir: 'ltr',
    regconfig: 'russian',
    search: 'words',
  },
  'pt-br': {
    code: 'pt-br',
    own: 'Português (Brasil)',
    english: 'Portuguese (Brazil)',
    cldr: 'pt-BR',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'portuguese',
    search: 'words',
  },
  'zh-cn': {
    code: 'zh-cn',
    own: '简体中文',
    english: 'Chinese (Simplified)',
    cldr: 'zh-Hans',
    script: 'Hans',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'substring',
  },
  'zh-tw': {
    code: 'zh-tw',
    own: '繁體中文',
    english: 'Chinese (Traditional)',
    cldr: 'zh-Hant',
    script: 'Hant',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'substring',
  },
  nl: {
    code: 'nl',
    own: 'Nederlands',
    english: 'Dutch',
    cldr: 'nl',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'dutch',
    search: 'words',
  },
  pl: {
    code: 'pl',
    own: 'Polski',
    english: 'Polish',
    cldr: 'pl',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  th: {
    code: 'th',
    own: 'ภาษาไทย',
    english: 'Thai',
    cldr: 'th',
    script: 'Thai',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'substring',
  },
  uk: {
    code: 'uk',
    own: 'Українська',
    english: 'Ukrainian',
    cldr: 'uk',
    script: 'Cyrl',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  it: {
    code: 'it',
    own: 'Italiano',
    english: 'Italian',
    cldr: 'it',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'italian',
    search: 'words',
  },
  'pt-pt': {
    code: 'pt-pt',
    own: 'Português (Portugal)',
    english: 'Portuguese (Portugal)',
    cldr: 'pt-PT',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'portuguese',
    search: 'words',
  },
  sv: {
    code: 'sv',
    own: 'Svenska',
    english: 'Swedish',
    cldr: 'sv',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'swedish',
    search: 'words',
  },
  da: {
    code: 'da',
    own: 'Dansk',
    english: 'Danish',
    cldr: 'da',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'danish',
    search: 'words',
  },
  nb: {
    code: 'nb',
    own: 'Norsk bokmål',
    english: 'Norwegian Bokmål',
    cldr: 'nb',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'norwegian',
    search: 'words',
  },
  fi: {
    code: 'fi',
    own: 'Suomi',
    english: 'Finnish',
    cldr: 'fi',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'finnish',
    search: 'words',
  },
  tr: {
    code: 'tr',
    own: 'Türkçe',
    english: 'Turkish',
    cldr: 'tr',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'turkish',
    search: 'words',
  },
  id: {
    code: 'id',
    own: 'Bahasa Indonesia',
    english: 'Indonesian',
    cldr: 'id',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'indonesian',
    search: 'words',
  },
  ro: {
    code: 'ro',
    own: 'Română',
    english: 'Romanian',
    cldr: 'ro',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'romanian',
    search: 'words',
  },
  hu: {
    code: 'hu',
    own: 'Magyar',
    english: 'Hungarian',
    cldr: 'hu',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'hungarian',
    search: 'words',
  },
  ja: {
    code: 'ja',
    own: '日本語',
    english: 'Japanese',
    cldr: 'ja',
    script: 'Jpan',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'substring',
  },
  ko: {
    code: 'ko',
    own: '한국어',
    english: 'Korean',
    cldr: 'ko',
    script: 'Kore',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'substring',
  },
  vi: {
    code: 'vi',
    own: 'Tiếng Việt',
    english: 'Vietnamese',
    cldr: 'vi',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  he: {
    code: 'he',
    own: 'עברית',
    english: 'Hebrew',
    cldr: 'he',
    script: 'Hebr',
    dir: 'rtl',
    regconfig: 'simple',
    search: 'words',
  },
  fa: {
    code: 'fa',
    own: 'فارسی',
    english: 'Persian',
    cldr: 'fa',
    script: 'Arab',
    dir: 'rtl',
    regconfig: 'simple',
    search: 'words',
  },
  ur: {
    code: 'ur',
    own: 'اردو',
    english: 'Urdu',
    cldr: 'ur',
    script: 'Arab',
    dir: 'rtl',
    regconfig: 'simple',
    search: 'words',
  },
  hi: {
    code: 'hi',
    own: 'हिन्दी',
    english: 'Hindi',
    cldr: 'hi',
    script: 'Deva',
    dir: 'ltr',
    regconfig: 'hindi',
    search: 'words',
  },
  bn: {
    code: 'bn',
    own: 'বাংলা',
    english: 'Bengali',
    cldr: 'bn',
    script: 'Beng',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  ms: {
    code: 'ms',
    own: 'Bahasa Melayu',
    english: 'Malay',
    cldr: 'ms',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  fil: {
    code: 'fil',
    own: 'Filipino',
    english: 'Filipino',
    cldr: 'fil',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  cs: {
    code: 'cs',
    own: 'Čeština',
    english: 'Czech',
    cldr: 'cs',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  sk: {
    code: 'sk',
    own: 'Slovenčina',
    english: 'Slovak',
    cldr: 'sk',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  el: {
    code: 'el',
    own: 'Ελληνικά',
    english: 'Greek',
    cldr: 'el',
    script: 'Grek',
    dir: 'ltr',
    regconfig: 'greek',
    search: 'words',
  },
  bg: {
    code: 'bg',
    own: 'Български',
    english: 'Bulgarian',
    cldr: 'bg',
    script: 'Cyrl',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  hr: {
    code: 'hr',
    own: 'Hrvatski',
    english: 'Croatian',
    cldr: 'hr',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  sr: {
    code: 'sr',
    own: 'Српски',
    english: 'Serbian',
    cldr: 'sr',
    script: 'Cyrl',
    dir: 'ltr',
    regconfig: 'serbian',
    search: 'words',
  },
  bs: {
    code: 'bs',
    own: 'Bosanski',
    english: 'Bosnian',
    cldr: 'bs',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  sl: {
    code: 'sl',
    own: 'Slovenščina',
    english: 'Slovenian',
    cldr: 'sl',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  lt: {
    code: 'lt',
    own: 'Lietuvių',
    english: 'Lithuanian',
    cldr: 'lt',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'lithuanian',
    search: 'words',
  },
  lv: {
    code: 'lv',
    own: 'Latviešu',
    english: 'Latvian',
    cldr: 'lv',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  et: {
    code: 'et',
    own: 'Eesti',
    english: 'Estonian',
    cldr: 'et',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  ca: {
    code: 'ca',
    own: 'Català',
    english: 'Catalan',
    cldr: 'ca',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'catalan',
    search: 'words',
  },
  sw: {
    code: 'sw',
    own: 'Kiswahili',
    english: 'Swahili',
    cldr: 'sw',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  mn: {
    code: 'mn',
    own: 'Монгол',
    english: 'Mongolian',
    cldr: 'mn',
    script: 'Cyrl',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
  uz: {
    code: 'uz',
    own: 'Oʻzbekcha',
    english: 'Uzbek',
    cldr: 'uz',
    script: 'Latn',
    dir: 'ltr',
    regconfig: 'simple',
    search: 'words',
  },
}

/** Every row, in table order. */
export const LANGUAGE_LIST: readonly Language[] = Object.values(LANGUAGES)

/**
 * The languages in the order a person picks one: English, then the
 * Latin-script languages, then the others, each group by code.
 */
export function pickerLanguages(): Language[] {
  const rank = (l: Language) => (l.code === 'en' ? 0 : l.script === 'Latn' ? 1 : 2)
  return [...LANGUAGE_LIST].sort((a, b) => rank(a) - rank(b) || a.code.localeCompare(b.code))
}

/** A language's row, or undefined for a code the product does not have. */
export function languageOf(code: string | null | undefined): Language | undefined {
  if (!code) return undefined
  return Object.prototype.hasOwnProperty.call(LANGUAGES, code)
    ? LANGUAGES[code as SupportedLocale]
    : undefined
}

/** A language's name in the page's language, or its code when the product does not name it. */
export function settingsLanguageName(intl: Pick<IntlShape, 'formatMessage'>, code: string): string {
  const descriptor = languageNameDescriptor('admin.settings.language.name.', code)
  return descriptor ? intl.formatMessage(descriptor) : code
}

/** Each language named in itself, keyed by code. */
export const LOCALE_NATIVE_NAMES: { readonly [code in SupportedLocale]: string } =
  Object.fromEntries(LANGUAGE_LIST.map((l) => [l.code, l.own])) as {
    [code in SupportedLocale]: string
  }

/** Each language named in English, keyed by code. */
export const LOCALE_ENGLISH_NAMES: { readonly [code in SupportedLocale]: string } =
  Object.fromEntries(LANGUAGE_LIST.map((l) => [l.code, l.english])) as {
    [code in SupportedLocale]: string
  }

/**
 * Catalogue key prefixes whose keys name each language in the page's
 * language (`<prefix><code>`). Generated from CLDR data by
 * `bun run i18n:language-names`; en.json's values are the table's English.
 */
export const LANGUAGE_NAME_KEY_PREFIXES = [
  'portal.hc.language.',
  'admin.settings.language.name.',
] as const

/** The message descriptor naming `code` under one of the name key prefixes. */
export function languageNameDescriptor(
  prefix: (typeof LANGUAGE_NAME_KEY_PREFIXES)[number],
  code: string
): { id: string; defaultMessage: string } | undefined {
  const language = languageOf(code)
  return language
    ? { id: `${prefix}${language.code}`, defaultMessage: language.english }
    : undefined
}
