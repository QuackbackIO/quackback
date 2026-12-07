/**
 * Guard: every workflow builder and workflow graph message formats in every
 * catalogue, plurals and rich-text tags included, so a hand-written ICU slip
 * in one language fails here instead of on the teammate's screen.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'

const DIR = join(import.meta.dirname, '..')
const PREFIXES = ['admin.automation.builder.', 'admin.automation.graph.', 'admin.automation.steps.']

/** A value for every argument these messages use; counts exercise several plural forms. */
const VALUES = {
  key: 'k',
  trigger: 't',
  name: 'n',
  priority: 'p',
  duration: 'd',
  time: 't',
  text: 'x',
  url: 'u',
  first: 'f',
  attribute: 'a',
  letter: 'A',
  field: 'f',
  number: 2,
  query: 'q',
  error: 'e',
  names: 'n',
  channel: 'c',
  body: 'b',
  summary: 's',
  example: '{token|fallback}',
  link: (chunks: unknown[]) => chunks.join(''),
  code: (chunks: unknown[]) => chunks.join(''),
}

const locales = readdirSync(DIR)
  .filter((file) => file.endsWith('.json'))
  .map((file) => file.replace(/\.json$/, ''))

describe('workflow builder messages format in every language', () => {
  for (const locale of locales) {
    it(`${locale}`, () => {
      const messages = JSON.parse(readFileSync(join(DIR, `${locale}.json`), 'utf8')) as Record<
        string,
        string
      >
      const errors: string[] = []
      const intl = createIntl({
        locale,
        messages,
        onError: (error) => errors.push(String(error.message)),
      })
      const ids = Object.keys(messages).filter((id) => PREFIXES.some((p) => id.startsWith(p)))
      expect(ids.length).toBeGreaterThan(300)
      for (const id of ids) {
        for (const count of [0, 1, 2, 3, 5, 11, 21, 100]) {
          const out = intl.formatMessage(
            { id },
            { ...VALUES, count, days: count, nodes: count, edges: count, minutes: count }
          )
          const text = Array.isArray(out) ? out.join('') : String(out)
          expect(text, `${locale} ${id}`).not.toMatch(/\{[a-z]+[,}]/i)
        }
      }
      expect(errors, locale).toEqual([])
    })
  }
})
