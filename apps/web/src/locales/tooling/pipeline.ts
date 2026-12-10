/**
 * The translation pipeline behind `bun run i18n:translate`: it drafts the
 * catalogue keys a language lacks, or whose English changed since it was
 * translated, with a model, checks every draft with the
 * same checks the catalogue tests run, retries a failed draft once with the
 * failure, and lists what still fails for a person to review. Never loaded
 * by the app.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { LANGUAGES, type Language } from '@/lib/shared/languages'
import type { SupportedLocale } from '@/lib/shared/i18n'
import type { Catalogue } from './catalogue'
import { LOCALES_DIR } from './catalogue'
import { checkTranslation, type GlossaryTerm, type Problem } from './checks'

/** Keys per model call: about one screen's strings. */
export const BATCH_SIZE = 80

/**
 * A related language whose translation of the same key goes with each
 * English as a reference for meaning (never for wording), where the product
 * has one.
 */
const REFERENCE_LANGUAGE: Readonly<Record<string, string>> = {
  'pt-pt': 'pt-br',
  'pt-br': 'es',
  uk: 'ru',
  ru: 'uk',
  'zh-tw': 'zh-cn',
  'zh-cn': 'zh-tw',
  bs: 'hr',
  hr: 'bs',
  sr: 'hr',
  sl: 'hr',
  sk: 'cs',
  cs: 'sk',
  nb: 'da',
  da: 'nb',
  sv: 'nb',
  ms: 'id',
  id: 'ms',
  bg: 'ru',
  mn: 'ru',
  ca: 'es',
  it: 'es',
  ro: 'it',
}

export function referenceLanguage(code: string, available: readonly string[]): string | undefined {
  const reference = REFERENCE_LANGUAGE[code]
  return reference && available.includes(reference) ? reference : undefined
}

/** A language's glossary and conventions, from src/locales/glossary/<code>.json and .md. */
export interface LanguageGuide {
  terms: GlossaryTerm[]
  conventions: string
}

/**
 * Reads the glossary: an array of `{ "en": "board", "<code>": "Board",
 * "note": "..." }`, and the conventions text beside it. Both are optional.
 */
export function loadGuide(code: string, dir = join(LOCALES_DIR, 'glossary')): LanguageGuide {
  const json = join(dir, `${code}.json`)
  const md = join(dir, `${code}.md`)
  const raw = existsSync(json)
    ? (JSON.parse(readFileSync(json, 'utf8')) as Record<string, string>[])
    : []
  return {
    terms: raw.map((entry) => ({
      en: entry.en,
      translation: entry[code] ?? entry.translation,
      ...(entry.note ? { note: entry.note } : {}),
    })),
    conventions: existsSync(md) ? readFileSync(md, 'utf8').trim() : '',
  }
}

/**
 * The keys a catalogue needs drafted: every en.json key it lacks or has
 * empty, optionally only those under `prefixes`, and every key in `redraft`
 * (stale ones whose English changed, see sources.ts), in en.json's order.
 */
export function pendingKeys(
  en: Catalogue,
  catalogue: Catalogue,
  prefixes: readonly string[] = [],
  redraft: readonly string[] = []
): string[] {
  const again = new Set(redraft)
  return Object.keys(en).filter(
    (key) =>
      again.has(key) ||
      (!catalogue[key]?.trim() &&
        (prefixes.length === 0 || prefixes.some((prefix) => key.startsWith(prefix))))
  )
}

/** A key's screen: its first three segments (`admin.inbox.list`). */
function screenOf(key: string): string {
  return key.split('.').slice(0, 3).join('.')
}

/**
 * Keys in batches of at most `size`, a batch holding whole screens where
 * they fit, so the model sees the strings that sit together.
 */
export function batchKeys(keys: readonly string[], size = BATCH_SIZE): string[][] {
  const screens = new Map<string, string[]>()
  for (const key of keys) {
    const screen = screenOf(key)
    screens.set(screen, [...(screens.get(screen) ?? []), key])
  }
  const batches: string[][] = []
  let current: string[] = []
  for (const group of screens.values()) {
    for (let start = 0; start < group.length; start += size) {
      const part = group.slice(start, start + size)
      if (current.length + part.length > size) {
        batches.push(current)
        current = []
      }
      current.push(...part)
    }
  }
  if (current.length > 0) batches.push(current)
  return batches.filter((batch) => batch.length > 0)
}

export interface BatchItem {
  key: string
  en: string
  /** The reference language's translation of the same key. */
  reference?: string
}

export interface ChatMessage {
  role: 'system' | 'user'
  content: string
}

/** The messages for one model call. The model answers with a JSON object of key to translation. */
export function buildPrompt(
  language: Language,
  guide: LanguageGuide,
  items: readonly BatchItem[],
  referenceName?: string,
  retry?: Readonly<Record<string, string[]>>
): ChatMessage[] {
  const glossary = guide.terms
    .map((t) => `- ${t.en}: ${t.translation}${t.note ? ` (${t.note})` : ''}`)
    .join('\n')
  const system = [
    `You translate the user interface of Quackback, a customer feedback and support product, from English into ${language.english} (${language.own}, code ${language.code}).`,
    'Rules:',
    '- Answer with one JSON object mapping each key to its translation, and nothing else.',
    '- Each string is an ICU message. Keep every {placeholder}, plural and select structure, # and <tag> exactly; translate only the words. Write every plural branch the language needs.',
    '- Never use an em dash, en dash or horizontal bar.',
    '- Product, brand and code names stay as written (Quackback, API, Slack, OAuth).',
    `- Write in the ${language.script} script.`,
    '- Use the glossary word for each product term, the same translation for the same English everywhere, and one register throughout.',
    referenceName
      ? `- The ${referenceName} translation beside an English string is a reference for meaning only.`
      : '',
    glossary ? `Glossary:\n${glossary}` : '',
    guide.conventions ? `Conventions:\n${guide.conventions}` : '',
  ]
    .filter(Boolean)
    .join('\n')
  const lines = items.map((item) => {
    const entry: Record<string, string> = { key: item.key, en: item.en }
    if (item.reference && referenceName) entry[referenceName] = item.reference
    const failed = retry?.[item.key]
    if (failed) entry.previousProblems = failed.join('; ')
    return JSON.stringify(entry)
  })
  const user = [
    retry
      ? 'Your earlier translations of these keys failed the checks named in previousProblems. Translate them again.'
      : 'Translate these strings.',
    ...lines,
  ].join('\n')
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ]
}

/** Calls the model with the messages and returns its answer's text. */
export type Model = (messages: ChatMessage[]) => Promise<string>

/** The JSON object in a model's answer, or an empty one when there is none. */
export function parseAnswer(text: string): Record<string, string> {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start === -1 || end <= start) return {}
  try {
    const value = JSON.parse(text.slice(start, end + 1)) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    )
  } catch {
    return {}
  }
}

export interface ReviewItem {
  locale: string
  key: string
  en: string
  /** The last draft, when the model gave one. */
  draft?: string
  /** For a small edit: the English the current translation was made from. */
  was?: string
  /** For a small edit: the current translation, to edit by hand. */
  translation?: string
  problems: string[]
}

export interface LanguageResult {
  /** Drafts that passed every check, ready to write. */
  accepted: Catalogue
  /** Keys that failed twice, for a person. */
  review: ReviewItem[]
  /** Accepted drafts with something worth a look (length, glossary, consistency). */
  warnings: Problem[]
}

const errorsOf = (problems: Problem[]) =>
  problems.filter((p) => p.severity === 'error').map((p) => p.message)

/**
 * Drafts `keys` for one language: one model call per batch, every draft
 * checked, failed keys sent back once with their problems, and what fails
 * again listed for review.
 */
export async function translateLanguage(options: {
  locale: SupportedLocale
  en: Catalogue
  keys: readonly string[]
  model: Model
  guide?: LanguageGuide
  reference?: { code: string; catalogue: Catalogue }
  existing?: Catalogue
  onBatch?: (done: number, total: number) => void
}): Promise<LanguageResult> {
  const { locale, en, keys, model } = options
  const language = LANGUAGES[locale]
  const guide = options.guide ?? { terms: [], conventions: '' }
  const referenceName = options.reference
    ? LANGUAGES[options.reference.code as SupportedLocale]?.english
    : undefined
  const result: LanguageResult = { accepted: {}, review: [], warnings: [] }
  const batches = batchKeys(keys)

  for (const [index, batch] of batches.entries()) {
    const item = (key: string): BatchItem => ({
      key,
      en: en[key],
      reference: options.reference?.catalogue[key],
    })
    let pending = batch
    let retry: Record<string, string[]> | undefined
    for (let attempt = 0; attempt < 2 && pending.length > 0; attempt++) {
      const answer = parseAnswer(
        await model(buildPrompt(language, guide, pending.map(item), referenceName, retry))
      )
      const failed: Record<string, string[]> = {}
      for (const key of pending) {
        const draft = answer[key]
        const problems =
          draft === undefined
            ? [{ key, severity: 'error' as const, message: 'no translation in the answer' }]
            : checkTranslation(locale, key, en[key], draft, guide.terms)
        const errors = errorsOf(problems)
        if (errors.length === 0) {
          result.accepted[key] = draft!
          result.warnings.push(...problems)
        } else if (attempt === 1) {
          result.review.push({ locale, key, en: en[key], draft, problems: errors })
        } else {
          failed[key] = errors
        }
      }
      pending = Object.keys(failed)
      retry = failed
    }
    options.onBatch?.(index + 1, batches.length)
  }
  result.warnings.push(
    ...consistencyWarnings(en, { ...options.existing, ...result.accepted }, result.accepted)
  )
  return result
}

/**
 * Drafts that translate an English string differently from the catalogue's
 * other translations of the same English.
 */
export function consistencyWarnings(
  en: Catalogue,
  catalogue: Catalogue,
  drafts: Catalogue
): Problem[] {
  const byEnglish = new Map<string, Set<string>>()
  for (const [key, value] of Object.entries(catalogue)) {
    if (!(key in en)) continue
    const set = byEnglish.get(en[key]) ?? new Set<string>()
    set.add(value)
    byEnglish.set(en[key], set)
  }
  return Object.keys(drafts).flatMap((key) => {
    const variants = byEnglish.get(en[key])
    return variants && variants.size > 1
      ? [
          {
            key,
            severity: 'warning' as const,
            message: `"${en[key]}" is translated ${variants.size} ways: ${[...variants].join(' / ')}`,
          },
        ]
      : []
  })
}
