/**
 * Checks one translated message against its English: the catalogue tests
 * and the translation pipeline share them, so a draft the pipeline accepts
 * passes the tests. Never loaded by the app.
 */
import { parse, TYPE, type MessageFormatElement } from '@formatjs/icu-messageformat-parser'
import { LANGUAGES, type Language } from '@/lib/shared/languages'
import type { SupportedLocale } from '@/lib/shared/i18n'
import { SAME_AS_ENGLISH, SAME_AS_ENGLISH_EVERYWHERE } from '../__tests__/same-as-english'

/** What a message is built from, apart from its words. */
export interface MessageShape {
  /** Argument names, including those inside plural and select branches. */
  args: Set<string>
  /** Rich text tag names (`<b>`). */
  tags: Set<string>
  /** Each plural or selectordinal, with the branch keywords it has. */
  plurals: { name: string; ordinal: boolean; branches: string[] }[]
}

/** The message's shape. Throws when the message is not a valid ICU message. */
export function messageShape(message: string): MessageShape {
  const shape: MessageShape = { args: new Set(), tags: new Set(), plurals: [] }
  walk(parse(message, { ignoreTag: false }), shape)
  return shape
}

function walk(elements: MessageFormatElement[], shape: MessageShape): void {
  for (const element of elements) {
    switch (element.type) {
      case TYPE.argument:
      case TYPE.number:
      case TYPE.date:
      case TYPE.time:
        shape.args.add(element.value)
        break
      case TYPE.tag:
        shape.tags.add(element.value)
        walk(element.children, shape)
        break
      case TYPE.select:
        shape.args.add(element.value)
        for (const option of Object.values(element.options)) walk(option.value, shape)
        break
      case TYPE.plural:
        shape.args.add(element.value)
        shape.plurals.push({
          name: element.value,
          ordinal: element.pluralType === 'ordinal',
          branches: Object.keys(element.options),
        })
        for (const option of Object.values(element.options)) walk(option.value, shape)
        break
      default:
        break
    }
  }
}

/** The CLDR tag `Intl` knows a product language by. */
function intlTag(locale: string): string {
  return (LANGUAGES as Record<string, Language | undefined>)[locale]?.cldr ?? locale
}

/**
 * The plural branches a cardinal count needs in `locale`, apart from
 * `other`: each category a whole number from 0 to 10,000 falls in. A
 * category only fractions or huge round numbers reach (French and Spanish
 * "many" is for a million; Czech "many" is for 1.5) is left out, because
 * the counts in the product are whole numbers people see.
 */
export function neededPluralBranches(locale: string, ordinal = false): string[] {
  const rules = new Intl.PluralRules(intlTag(locale), { type: ordinal ? 'ordinal' : 'cardinal' })
  const found = new Set<string>()
  for (let n = 0; n <= 10_000; n++) found.add(rules.select(n))
  found.delete('other')
  return [...found].sort()
}

/** Each plural in `message` that lacks a branch `locale` needs (`{count} lacks few`). */
export function pluralProblems(locale: string, message: string): string[] {
  const problems: string[] = []
  for (const plural of messageShape(message).plurals) {
    if (!plural.branches.includes('other')) {
      problems.push(`{${plural.name}} has no other branch`)
      continue
    }
    // A plural with an exact branch (`=0 {None} other {# items}`) picks
    // between fixed texts rather than inflecting a count.
    if (plural.branches.some((branch) => branch.startsWith('='))) continue
    const missing = neededPluralBranches(locale, plural.ordinal).filter(
      (branch) => !plural.branches.includes(branch)
    )
    if (missing.length > 0) problems.push(`{${plural.name}} lacks ${missing.join(', ')}`)
  }
  return problems
}

/** Unicode script names for each ISO 15924 script code the table uses. */
const SCRIPT_NAMES: Readonly<Record<string, readonly string[]>> = {
  Latn: ['Latin'],
  Cyrl: ['Cyrillic'],
  Arab: ['Arabic'],
  Thai: ['Thai'],
  Hans: ['Han'],
  Hant: ['Han'],
  Jpan: ['Han', 'Hiragana', 'Katakana'],
  Kore: ['Hangul', 'Han'],
  Hebr: ['Hebrew'],
  Grek: ['Greek'],
  Deva: ['Devanagari'],
  Beng: ['Bengali'],
}

function scriptPattern(names: readonly string[]): RegExp {
  return new RegExp(names.map((name) => `\\p{Script_Extensions=${name}}`).join('|'), 'u')
}

/**
 * A message's words: its literal text, inside plural, select and tag
 * branches too, without placeholders, `#` or tag names.
 */
export function wordsOf(message: string): string {
  try {
    return literals(parse(message, { ignoreTag: false }))
  } catch {
    return message.replace(/<\/?[a-zA-Z][\w-]*\s*\/?>/g, ' ').replace(/\{[^{}]*\}/g, ' ')
  }
}

function literals(elements: MessageFormatElement[]): string {
  const parts: string[] = []
  for (const element of elements) {
    if (element.type === TYPE.literal) parts.push(element.value)
    else if (element.type === TYPE.tag) parts.push(literals(element.children))
    else if (element.type === TYPE.plural || element.type === TYPE.select) {
      for (const option of Object.values(element.options)) parts.push(literals(option.value))
    } else parts.push(' ')
  }
  return parts.join(' ')
}

/**
 * Whether text reads as a phrase: a line of three words or more, one in
 * lower case, once web addresses, email addresses and domains are left out.
 * Anything else is a name, term or example kept as written ("Webhook",
 * "ping URL", name@example.com, a list of product names) and needs no
 * letter of the language's own script.
 */
function isPhrase(text: string): boolean {
  return text.split('\n').some((line) => {
    const words = line.replace(/\S*[@.:/]\S*/g, ' ').match(/\p{L}+/gu) ?? []
    return words.length >= 3 && words.some((word) => /^\p{Ll}/u.test(word))
  })
}

export interface ScriptCheck {
  /** Letters in `value` from a script the language does not write in (Latin is always allowed). */
  foreign: string[]
  /** True when the English has words to translate and `value`, a phrase, has no letter in the language's own script. */
  noOwnScript: boolean
}

/**
 * Whether a message is written in `locale`'s script. Latin letters are
 * always allowed (product and brand names); for a language written in
 * another script, a message whose English has words needs at least one
 * letter of its own script.
 */
export function checkScript(locale: SupportedLocale, english: string, value: string): ScriptCheck {
  const script = LANGUAGES[locale].script
  const names = SCRIPT_NAMES[script]
  if (!names) throw new Error(`No Unicode script names for ${script} (${locale}); add them`)
  const own = scriptPattern(names)
  // Common and Inherited letters (a modifier apostrophe, the Arabic
  // tatweel) belong to no one language's script.
  const allowed = scriptPattern([...names, 'Latin', 'Common', 'Inherited'])
  const foreign = [
    ...new Set([...wordsOf(value)].filter((c) => /\p{L}/u.test(c) && !allowed.test(c))),
  ]
  const hasWords = /\p{L}{3,}/u.test(wordsOf(english).replace(/https?:\S+/g, ''))
  const text = wordsOf(value)
  const noOwnScript = script !== 'Latn' && hasWords && isPhrase(text) && !own.test(text)
  return { foreign, noOwnScript }
}

/**
 * Dashes no catalogue may use: em dash, en dash, horizontal bar. A dash
 * between clauses reads as machine-written in every language, so a
 * sentence takes a full stop, comma or colon, and a range takes words
 * ("from {start} to {end}").
 */
export const FORBIDDEN_DASHES = /[–—―]/

/**
 * Decimal digits other than 0-9 (Persian, Bengali, Arabic-Indic ...). The app
 * pins Latin digits for every date and number (lib/shared/intl-calendar.ts),
 * so a catalogue that writes native digits shows two scripts side by side.
 */
export const NON_LATIN_DIGITS = /(?![0-9])\p{Nd}/u

export interface Problem {
  key: string
  /** `error` blocks a draft; `warning` is listed for review. */
  severity: 'error' | 'warning'
  message: string
}

/** A glossary entry: an English product word and the language's word for it. */
export interface GlossaryTerm {
  en: string
  translation: string
  note?: string
}

/**
 * Whether `value` is `english` copied over untranslated: the same text, with
 * words to translate once placeholders are removed, and not a string the
 * language keeps as written (`SAME_AS_ENGLISH`).
 */
export function isCopiedEnglish(locale: string, english: string, value: string): boolean {
  if (value !== english) return false
  if (!/[A-Za-z]{2,}/.test(english.replace(/\{[^{}]*\}/g, ''))) return false
  return (
    !SAME_AS_ENGLISH_EVERYWHERE.includes(english) && !SAME_AS_ENGLISH[locale]?.includes(english)
  )
}

/**
 * Every problem with `value` as `locale`'s translation of `english`: it
 * must parse, keep the English's placeholders and tags, have each plural
 * branch the language needs, use no long dash, be in the language's
 * script and not be the English copied over. Over 1.6 times the English
 * length, or a glossary word in the English whose translation is missing, is
 * a warning: a language that inflects uses the glossary word in a form a
 * substring test misses, so refusing would retry and review correct drafts.
 */
export function checkTranslation(
  locale: SupportedLocale,
  key: string,
  english: string,
  value: string,
  glossary: readonly GlossaryTerm[] = []
): Problem[] {
  const problems: Problem[] = []
  const error = (message: string) => problems.push({ key, severity: 'error', message })
  const warning = (message: string) => problems.push({ key, severity: 'warning', message })
  if (!value.trim()) {
    error('empty')
    return problems
  }
  let source: MessageShape
  try {
    source = messageShape(english)
  } catch {
    return problems
  }
  let shape: MessageShape
  try {
    shape = messageShape(value)
  } catch (cause) {
    error(`not a valid ICU message (${(cause as Error).message})`)
    return problems
  }
  const same = (a: Set<string>, b: Set<string>) =>
    [...a].sort().join(',') === [...b].sort().join(',')
  if (!same(source.args, shape.args)) {
    error(
      `placeholders differ: English {${[...source.args].join('}, {')}}, got {${[...shape.args].join('}, {')}}`
    )
  }
  if (!same(source.tags, shape.tags)) {
    error(
      `tags differ: English <${[...source.tags].join('>, <')}>, got <${[...shape.tags].join('>, <')}>`
    )
  }
  for (const problem of pluralProblems(locale, value)) error(`plural ${problem}`)
  if (FORBIDDEN_DASHES.test(value)) error('uses a long dash (em dash, en dash or bar)')
  if (NON_LATIN_DIGITS.test(value)) error('uses digits other than 0-9')
  if (locale !== 'en') {
    if (isCopiedEnglish(locale, english, value)) error('identical to the English')
    const script = checkScript(locale, english, value)
    if (script.foreign.length > 0) error(`letters from another script: ${script.foreign.join(' ')}`)
    if (script.noOwnScript && value !== english) {
      error(`no letter in the ${LANGUAGES[locale].script} script`)
    }
  }
  const englishWords = wordsOf(english).trim()
  // A plural or select joins its branches' words, so only plain text is compared.
  const plain = source.plurals.length === 0 && !/\{\s*\w+\s*,\s*select\s*,/.test(english)
  if (
    plain &&
    englishWords.length >= 12 &&
    wordsOf(value).trim().length > englishWords.length * 1.6
  ) {
    warning('over 1.6 times the English length')
  }
  for (const term of glossary) {
    const inEnglish = new RegExp(`\\b${escapeRegExp(term.en)}`, 'i').test(english)
    if (
      inEnglish &&
      !value.toLocaleLowerCase(locale).includes(term.translation.toLocaleLowerCase(locale))
    ) {
      warning(`glossary: "${term.en}" is "${term.translation}"`)
    }
  }
  return problems
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
