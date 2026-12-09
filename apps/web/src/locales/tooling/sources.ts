/**
 * The source lock (src/locales/lock/source-hashes.json): for every key, a
 * short hash of the English each language's translation was made from. When
 * en.json's English for a key changes, its hash no longer matches and the
 * translations are stale: `bun run i18n:translate` drafts them again, or
 * lists a small edit for a person to apply, and `bun run i18n:sources`
 * reports them. Never loaded by the app.
 *
 * One file for all languages keeps a change small in a diff: an entry is a
 * single hash while every language was translated from the same English,
 * which is almost always, so a changed English string changes one line.
 * Only a language that lags behind the others gets its own hash, in an
 * object whose `"*"` covers every language it does not name.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LOCALES_DIR, type Catalogue } from './catalogue'

/** An entry: one hash for every language, or per language with `"*"` for the rest. */
export type SourceEntry = string | Record<string, string>
export type SourceLock = Record<string, SourceEntry>

/** The key in an entry object that stands for every language it does not name. */
export const EVERY_LANGUAGE = '*'

export const LOCK_PATH = join(LOCALES_DIR, 'lock', 'source-hashes.json')

/** A short hash of an English message: the first 8 hex digits of its SHA-256. */
export function sourceHash(english: string): string {
  return createHash('sha256').update(english, 'utf8').digest('hex').slice(0, 8)
}

export function readLock(path = LOCK_PATH): SourceLock {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as SourceLock) : {}
}

/** The lock as the repo keeps it, formatted like the catalogues. */
export function formatLock(lock: SourceLock): string {
  return `${JSON.stringify(lock, null, 2)}\n`
}

export function writeLock(lock: SourceLock, path = LOCK_PATH): void {
  writeFileSync(path, formatLock(lock))
}

/** The hash of the English a language's translation of `key` was made from, if recorded. */
export function recordedHash(lock: SourceLock, key: string, locale: string): string | undefined {
  const entry = lock[key]
  if (entry === undefined) return undefined
  if (typeof entry === 'string') return entry
  return entry[locale] ?? entry[EVERY_LANGUAGE]
}

/**
 * The shortest entry for per-language hashes: one hash when every language
 * has the same, else the most common one as `"*"` and the others by name. A
 * language with no hash keeps none, so then every language is named.
 */
export function compactEntry(
  hashes: Readonly<Record<string, string>>,
  locales: readonly string[]
): SourceEntry | undefined {
  const known = locales.filter((locale) => hashes[locale] !== undefined)
  if (known.length === 0) return undefined
  if (known.length < locales.length) {
    return Object.fromEntries(known.map((locale) => [locale, hashes[locale]]))
  }
  const counts = new Map<string, number>()
  for (const locale of locales) counts.set(hashes[locale], (counts.get(hashes[locale]) ?? 0) + 1)
  const common = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0]
  if (counts.size === 1) return common
  const entry: Record<string, string> = { [EVERY_LANGUAGE]: common }
  for (const locale of locales) if (hashes[locale] !== common) entry[locale] = hashes[locale]
  return entry
}

/** The lock's keys in en.json's order, then any en.json lacks. */
function ordered(lock: SourceLock, en: Catalogue): SourceLock {
  const out: SourceLock = {}
  for (const key of Object.keys(en)) if (lock[key] !== undefined) out[key] = lock[key]
  for (const [key, entry] of Object.entries(lock)) if (!(key in out)) out[key] = entry
  return out
}

/**
 * The lock with each `{ key, locale }` recorded as translated from en.json's
 * English as it is now. `locales` is every language but English.
 */
export function recordSources(
  lock: SourceLock,
  en: Catalogue,
  locales: readonly string[],
  translated: Iterable<{ key: string; locale: string }>
): SourceLock {
  const byKey = new Map<string, string[]>()
  for (const { key, locale } of translated) {
    if (!(key in en)) continue
    byKey.set(key, [...(byKey.get(key) ?? []), locale])
  }
  const next: SourceLock = { ...lock }
  for (const [key, changed] of byKey) {
    const hashes: Record<string, string> = {}
    for (const locale of locales) {
      const hash = recordedHash(lock, key, locale)
      if (hash !== undefined) hashes[locale] = hash
    }
    for (const locale of changed) hashes[locale] = sourceHash(en[key])
    const entry = compactEntry(hashes, locales)
    if (entry === undefined) delete next[key]
    else next[key] = entry
  }
  return ordered(next, en)
}

/** A lock that records every key as translated from today's English. */
export function seedLock(en: Catalogue): SourceLock {
  return Object.fromEntries(Object.entries(en).map(([key, text]) => [key, sourceHash(text)]))
}

/** The lock without the keys en.json no longer has. */
export function pruneLock(lock: SourceLock, en: Catalogue): SourceLock {
  return Object.fromEntries(Object.entries(lock).filter(([key]) => key in en))
}

/** Keys whose English changed since `locale` translated them, in en.json's order. */
export function staleKeys(en: Catalogue, lock: SourceLock, locale: string): string[] {
  return Object.keys(en).filter((key) => {
    const hash = recordedHash(lock, key, locale)
    return hash !== undefined && hash !== sourceHash(en[key])
  })
}

/** Keys the lock has no hash for in `locale`, in en.json's order. */
export function unrecordedKeys(en: Catalogue, lock: SourceLock, locale: string): string[] {
  return Object.keys(en).filter((key) => recordedHash(lock, key, locale) === undefined)
}

/** Keys added to en.json, or whose English changed, between two versions of it. */
export function changedKeys(before: Catalogue, after: Catalogue): string[] {
  return Object.keys(after).filter((key) => before[key] !== after[key])
}

/**
 * The first English for `key` in `history` (newest first) whose hash is
 * `hash`: the English a stale translation was made from.
 */
export function findEnglish(
  key: string,
  hash: string,
  history: Iterable<Catalogue>
): string | undefined {
  for (const catalogue of history) {
    const text = catalogue[key]
    if (text !== undefined && sourceHash(text) === hash) return text
  }
  return undefined
}

const words = (text: string) => text.split(/\s+/).filter(Boolean)

/** The longest common subsequence table of two word lists. */
function lcsTable(a: readonly string[], b: readonly string[]): number[][] {
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i][j] =
        a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1])
    }
  }
  return table
}

/** The ICU structure of a message: its braces and the words that open each `{name, type`. */
function structureOf(text: string): string {
  return (text.match(/\{\s*[\w.]+\s*(,\s*\w+)?|[{}]|<\/?\w+>/g) ?? []).join('')
}

/** The share of a message's words that may change for the edit to count as small. */
export const SMALL_EDIT_SHARE = 0.4

/**
 * Whether the English changed little enough for a person to edit each
 * translation by hand: the ICU structure (placeholders, plurals, tags) is
 * the same, and at most `SMALL_EDIT_SHARE` of the longer version's words
 * changed. A one-word message that changed is a new message.
 */
export function isSmallEdit(before: string, after: string): boolean {
  if (before === after) return true
  if (structureOf(before) !== structureOf(after)) return false
  const a = words(before)
  const b = words(after)
  const common = lcsTable(a, b)[0][0]
  const edits = Math.max(a.length - common, b.length - common)
  return edits <= SMALL_EDIT_SHARE * Math.max(a.length, b.length)
}

/**
 * The change between two English strings, word by word: removed words in
 * `[-...-]`, added ones in `{+...+}`.
 */
export function wordDiff(before: string, after: string): string {
  const a = words(before)
  const b = words(after)
  const table = lcsTable(a, b)
  const out: string[] = []
  let removed: string[] = []
  let added: string[] = []
  const flush = () => {
    if (removed.length) out.push(`[-${removed.join(' ')}-]`)
    if (added.length) out.push(`{+${added.join(' ')}+}`)
    removed = []
    added = []
  }
  let i = 0
  let j = 0
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      flush()
      out.push(a[i])
      i++
      j++
    } else if (j < b.length && (i === a.length || table[i][j + 1] >= table[i + 1][j])) {
      added.push(b[j++])
    } else {
      removed.push(a[i++])
    }
  }
  flush()
  return out.join(' ')
}

/** A stale key small enough to edit by hand, for a person to review. */
export interface SmallEdit {
  key: string
  locale: string
  /** The English the translation was made from. */
  was: string
  /** en.json's English now. */
  now: string
  /** The translation as it is, made from `was`. */
  translation: string
}

/**
 * Splits one language's stale keys under `prefixes`: a small edit whose old
 * English is known goes to a person (shown beside the new English), and
 * every other stale key is drafted again.
 */
export function planStale(options: {
  en: Catalogue
  lock: SourceLock
  locale: string
  catalogue: Catalogue
  prefixes?: readonly string[]
  oldEnglish: (key: string, hash: string) => string | undefined
}): { redraft: string[]; edits: SmallEdit[] } {
  const { en, lock, locale, catalogue } = options
  const prefixes = options.prefixes ?? []
  const redraft: string[] = []
  const edits: SmallEdit[] = []
  for (const key of staleKeys(en, lock, locale)) {
    if (prefixes.length > 0 && !prefixes.some((prefix) => key.startsWith(prefix))) continue
    const translation = catalogue[key]
    const was = options.oldEnglish(key, recordedHash(lock, key, locale)!)
    if (translation?.trim() && was !== undefined && isSmallEdit(was, en[key])) {
      edits.push({ key, locale, was, now: en[key], translation })
    } else {
      redraft.push(key)
    }
  }
  return { redraft, edits }
}

/**
 * Small edits grouped by key, each shown as the old English, the new
 * English, the change, and every language's translation to edit.
 */
export function formatEdits(edits: readonly SmallEdit[]): string {
  const byKey = new Map<string, SmallEdit[]>()
  for (const edit of edits) byKey.set(edit.key, [...(byKey.get(edit.key) ?? []), edit])
  const blocks: string[] = []
  for (const [key, group] of byKey) {
    const { was, now } = group[0]
    blocks.push(
      [
        key,
        `  English was: ${was}`,
        `  English now: ${now}`,
        `  change:      ${wordDiff(was, now)}`,
        ...group.map((edit) => `  ${edit.locale}: ${edit.translation}`),
      ].join('\n')
    )
  }
  return blocks.join('\n\n')
}

/** A key in the check, with the languages it applies to. */
export interface KeyProblem {
  key: string
  locales: string[]
}

/**
 * The check a pull request runs. A key whose English it adds or rewords
 * (en.json differs from `base`) fails while any language is stale or has no
 * hash for it. Every other stale or unrecorded key is a warning, so a key
 * left behind before the pull request never fails it. Without `base`
 * (en.json unreadable there, or no pull request) nothing fails.
 */
export function checkSources(options: {
  en: Catalogue
  lock: SourceLock
  locales: readonly string[]
  base?: Catalogue
}): {
  stale: KeyProblem[]
  unrecorded: KeyProblem[]
  warnStale: KeyProblem[]
  warnUnrecorded: KeyProblem[]
} {
  const { en, lock, locales, base } = options
  const own = new Set(base ? changedKeys(base, en) : [])
  const byKey = (pick: (locale: string) => string[]): KeyProblem[] => {
    const found = new Map<string, string[]>()
    for (const locale of locales) {
      for (const key of pick(locale)) found.set(key, [...(found.get(key) ?? []), locale])
    }
    return Object.keys(en)
      .filter((key) => found.has(key))
      .map((key) => ({ key, locales: found.get(key)! }))
  }
  const stale = byKey((locale) => staleKeys(en, lock, locale))
  const unrecorded = byKey((locale) => unrecordedKeys(en, lock, locale))
  return {
    stale: stale.filter(({ key }) => own.has(key)),
    unrecorded: unrecorded.filter(({ key }) => own.has(key)),
    warnStale: stale.filter(({ key }) => !own.has(key)),
    warnUnrecorded: unrecorded.filter(({ key }) => !own.has(key)),
  }
}
