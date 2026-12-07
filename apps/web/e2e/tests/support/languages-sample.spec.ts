/**
 * Page-walking specs sample languages (area LANG-SAMPLE): a spec that opens
 * pages per language loops over SAMPLE_LOCALES (support/languages.ts), or a
 * few of them, never over every language, so an added language adds no walk
 * to any run. Every language's words stay checked in full by the catalogue
 * unit tests (src/locales/__tests__), which need no browser.
 *
 * Static checks over the spec files, like LANG-SWEEP-ADMIN-0.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, expect } from '../../support/fixtures'
import { SAMPLE_LOCALES } from '../../support/languages'

const here = dirname(fileURLToPath(import.meta.url))
const TESTS = join(here, '..')
const LOCALES_DIR = join(here, '../../../src/locales')

/** The product's languages, as the catalogue files name them. */
function productLocales(): Set<string> {
  return new Set(
    readdirSync(LOCALES_DIR)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.slice(0, -'.json'.length))
  )
}

function specFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return specFiles(path)
    return entry.name.endsWith('.spec.ts') ? [path] : []
  })
}

/** Array literals of quoted strings only, with the strings they hold and where they start. */
function stringLists(source: string): { values: string[]; at: number }[] {
  const lists: { values: string[]; at: number }[] = []
  for (const match of source.matchAll(/\[([^[\]]*)\]/g)) {
    const body = match[1]!
    const values = [...body.matchAll(/'([^'\n]*)'/g)].map(([, value]) => value!)
    // Only quoted strings, commas and white space: a list of strings.
    if (values.length > 0 && /^[\s,]*$/.test(body.replace(/'[^'\n]*'/g, ''))) {
      lists.push({ values, at: match.index })
    }
  }
  return lists
}

/**
 * The languages each `for (const x of ...)` loop walks, when it walks a list
 * of product languages: written inline, or a list constant named in the file.
 */
function languageLoops(source: string, locales: Set<string>): string[][] {
  const named = new Map<string, string[]>()
  for (const match of source.matchAll(/const (\w+)(?::[^=\n]*)? = \[([^[\]]*)\]/g)) {
    const list = stringLists(`[${match[2]}]`)[0]
    if (list) named.set(match[1]!, list.values)
  }
  const loops: string[][] = []
  for (const match of source.matchAll(/for \(const \w+ of (\w+|\[[^[\]]*\])/g)) {
    const iterable = match[1]!
    const values = iterable.startsWith('[')
      ? (stringLists(iterable)[0]?.values ?? [])
      : (named.get(iterable) ?? [])
    if (values.length > 1 && values.every((value) => locales.has(value))) loops.push(values)
  }
  return loops
}

/**
 * Loops that walk languages outside the sample on purpose: each tests a
 * property of those very languages, so a sampled language would not do.
 * Keyed by spec file and the languages walked, in order.
 */
const WALKS_BY_PROPERTY: Record<string, string> = {
  // LANG-ADS-3: French date spacing, the Thai calendar, Arabic digits.
  'support/languages-admin-shared.spec.ts: fr, th, ar': 'date formats',
  // LANG-ADS-6: German, French and Arabic group thousands differently.
  'support/languages-admin-shared.spec.ts: de, fr, ar': 'number grouping',
  // LANG-PER-2: the picker keeps each language's region tag (pt-BR, zh-CN).
  'support/languages-person.spec.ts: pt-br, zh-cn, th, uk, es': 'region tags',
}

/**
 * Lists that name every language on purpose: each checks the language table
 * itself, opening one page for the whole list, so a new language adds no walk.
 * Keyed by spec file.
 */
const LISTS_OF_EVERY_LANGUAGE: Record<string, string> = {
  // LANG-TOOL-1: the Preferences picker's order, written out.
  'support/languages-table.spec.ts': 'picker order',
}

test.describe('page-walking specs sample languages', () => {
  test(
    'LANG-SAMPLE-0 no spec loops over every language: none imports OTHER_LOCALES, no list names more than the sample, and a loop over languages stays in the sample unless it tests those languages',
    { tag: '@core' },
    () => {
      const locales = productLocales()
      // The catalogue folder was read at all, and the sample is product languages.
      expect(locales.size).toBeGreaterThan(SAMPLE_LOCALES.length)
      expect(SAMPLE_LOCALES.filter((locale) => !locales.has(locale))).toEqual([])

      const files = specFiles(TESTS)
      expect(files.length).toBeGreaterThan(50)
      const found: string[] = []
      const excused = new Set<string>()
      const listed = new Set<string>()
      const sample = new Set<string>(SAMPLE_LOCALES)
      for (const file of files) {
        if (file === fileURLToPath(import.meta.url)) continue
        const source = readFileSync(file, 'utf8')
        const name = relative(TESTS, file)
        if (/\bOTHER_LOCALES\b/.test(source)) found.push(`${name}: OTHER_LOCALES`)
        for (const { values } of stringLists(source)) {
          const named = values.filter((value) => locales.has(value))
          if (named.length <= SAMPLE_LOCALES.length) continue
          if (name in LISTS_OF_EVERY_LANGUAGE) listed.add(name)
          else found.push(`${name}: [${named.join(', ')}]`)
        }
        for (const walked of languageLoops(source, locales)) {
          const key = `${name}: ${walked.join(', ')}`
          const outside = walked.some((value) => !sample.has(value))
          if (outside && !(key in WALKS_BY_PROPERTY)) found.push(`${key} (outside the sample)`)
          if (key in WALKS_BY_PROPERTY) excused.add(key)
        }
      }
      expect(found).toEqual([])
      // Every excused walk still exists, so the list cannot hide a new one.
      expect([...excused].sort()).toEqual(Object.keys(WALKS_BY_PROPERTY).sort())
      expect([...listed].sort()).toEqual(Object.keys(LISTS_OF_EVERY_LANGUAGE).sort())
    }
  )
})
