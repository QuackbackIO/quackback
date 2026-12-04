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

/** Array literals of quoted strings only, with the strings they hold. */
function stringLists(source: string): string[][] {
  const lists: string[][] = []
  for (const [, body] of source.matchAll(/\[([^[\]]*)\]/g)) {
    const values = [...body.matchAll(/'([^'\n]*)'/g)].map(([, value]) => value)
    // Only quoted strings, commas and white space: a list of strings.
    if (values.length > 0 && /^[\s,]*$/.test(body.replace(/'[^'\n]*'/g, ''))) lists.push(values)
  }
  return lists
}

test.describe('page-walking specs sample languages', () => {
  test(
    'LANG-SAMPLE-0 no spec loops over every language: none imports OTHER_LOCALES, and no list names more than the sample',
    { tag: '@core' },
    () => {
      const locales = productLocales()
      // The catalogue folder was read at all, and the sample is product languages.
      expect(locales.size).toBeGreaterThan(SAMPLE_LOCALES.length)
      expect(SAMPLE_LOCALES.filter((locale) => !locales.has(locale))).toEqual([])

      const files = specFiles(TESTS)
      expect(files.length).toBeGreaterThan(50)
      const found: string[] = []
      for (const file of files) {
        if (file === fileURLToPath(import.meta.url)) continue
        const source = readFileSync(file, 'utf8')
        const name = relative(TESTS, file)
        if (/\bOTHER_LOCALES\b/.test(source)) found.push(`${name}: OTHER_LOCALES`)
        for (const list of stringLists(source)) {
          const named = list.filter((value) => locales.has(value))
          if (named.length > SAMPLE_LOCALES.length) found.push(`${name}: [${named.join(', ')}]`)
        }
      }
      expect(found).toEqual([])
    }
  )
})
