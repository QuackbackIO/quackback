/**
 * Guard: every people, help center and status message formats in every
 * catalogue, plurals and rich-text tags included, so a hand-written ICU slip
 * in one language fails here instead of on the teammate's screen.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createIntl } from 'react-intl'

const DIR = join(import.meta.dirname, '..')
const PREFIXES = ['admin.people.', 'admin.helpCenter.', 'admin.status.']

const chunks = (parts: unknown[]) => parts.join('')

/** A value for every argument these messages use; counts exercise several plural forms. */
const VALUES = {
  name: 'n',
  lead: 'l',
  user: 'u',
  email: 'e@example.com',
  emails: 'a@example.com, b@example.com',
  reason: 'r',
  date: 'd',
  time: 't',
  amount: '$1',
  field: 'f',
  language: 'Deutsch',
  own: 'English',
  rate: '40%',
  levels: 5,
  contents: 'c',
  detail: 'd',
  problems: 'p',
  plan: 'Pro',
  pct: '99%',
  names: 'A',
  duration: '1h',
  window: 'w',
  day: 'Mon',
  start: '1',
  end: '2',
  state: 's',
  direct: 1,
  total: 2,
  missed: 1,
  sent: 1,
  failed: 2,
  domain: 'example.com',
  permission: 'status_page.publish',
  publish: 'status_page.publish',
  manage: 'status_page.manage',
  min: 1,
  path: 'data.state',
  max: 2,
  minutes: 2,
  ms: 2,
  remaining: 2,
  seconds: 2,
  Import: 'x',
  Tags: 'x',
  ago: 'x',
  alert: 'x',
  cause: 'x',
  channel: 'x',
  codes: 'x',
  from: 'x',
  group: 'x',
  headline: 'x',
  impact: 'x',
  interval: 'x',
  location: 'x',
  posted: 'x',
  range: 'x',
  service: 'x',
  started: 'x',
  status: 'x',
  text: 'x',
  to: 'x',
  value: 'x',
  when: 'x',
  muted: chunks,
  b: chunks,
  stage: chunks,
  title: chunks,
}

const locales = readdirSync(DIR)
  .filter((file) => file.endsWith('.json'))
  .map((file) => file.replace(/\.json$/, ''))

describe('people, help center and status messages format in every language', () => {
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
      expect(ids.length).toBeGreaterThan(900)
      for (const id of ids) {
        for (const count of [0, 1, 2, 3, 5, 11, 21, 100]) {
          const out = intl.formatMessage({ id }, { ...VALUES, count, days: count })
          const text = Array.isArray(out) ? out.join('') : String(out)
          expect(text, `${locale} ${id}`).not.toMatch(/\{[a-z]+[,}]/i)
        }
      }
      expect(errors, locale).toEqual([])
    })
  }
})
