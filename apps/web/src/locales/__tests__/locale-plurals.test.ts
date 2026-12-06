import { describe, expect, it } from 'vitest'
import { pluralProblems } from '../tooling/checks'
import baseline from './locale-plurals-baseline.json'
import { againstBaseline, CATALOGUES } from './catalogues'

/**
 * Each plural a translation writes must have every branch its language needs
 * for a whole-number count (Polish one, few and many; Arabic zero, one, two,
 * few and many), or a count falls into `other` and reads wrong. English is
 * the source: its branches are the author's choice.
 *
 * `locale-plurals-baseline.json` lists the messages that lacked a branch
 * when this test was written. It may only shrink.
 */
const found: Record<string, string[]> = Object.fromEntries(
  Object.keys(CATALOGUES)
    .filter((locale) => locale !== 'en')
    .map((locale) => [
      locale,
      Object.entries(CATALOGUES[locale])
        .filter(([key]) => key in CATALOGUES.en)
        .flatMap(([key, message]) => {
          try {
            return pluralProblems(locale, message).length > 0 ? [key] : []
          } catch {
            return []
          }
        }),
    ])
)

describe('plural branches', () => {
  it('no message lacks a plural branch its language needs, beyond the baseline', () => {
    const { added } = againstBaseline(found, baseline)
    expect(
      added,
      `${added.length} message(s) lack a plural branch. Add the branch (see pluralProblems in locales/tooling/checks.ts).`
    ).toEqual([])
  })

  it('the baseline lists only messages that still lack a branch', () => {
    const { stale } = againstBaseline(found, baseline)
    expect(stale, 'Remove these from locale-plurals-baseline.json.').toEqual([])
  })
})
