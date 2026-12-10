/**
 * The detector over a corpus of mixed posts: reports in 25 languages with 15
 * kinds of pasted English, English posts quoting other languages, and close
 * language pairs. It may leave any of them to the model, but it must never
 * name a wrong language. Floors on the right answers keep a detector that
 * names nothing from passing.
 */
import { describe, expect, it } from 'vitest'
import { detectPostLanguage } from '../post-language.detect'
import {
  CLOSE_PAIRS,
  ENGLISH_QUOTING,
  INLINE_ENGLISH,
  PASTES,
  REPORTS,
} from './fixtures/post-language-corpus'

type Case = { group: string; id: string; want: string; title: string; content: string }

const cases: Case[] = [
  // A report: a title, one sentence of prose, then the pasted English.
  ...Object.entries(REPORTS).flatMap(([want, [title, sentence]]) =>
    Object.entries(PASTES).map(([kind, paste]) => ({
      group: 'report',
      id: `${want}/${kind}`,
      want,
      title,
      content: `${sentence}\n${paste}`,
    }))
  ),
  // The title is the only prose; the pasted English is the whole body.
  ...Object.entries(REPORTS).flatMap(([want, [title]]) =>
    Object.entries(PASTES).map(([kind, paste]) => ({
      group: 'title only',
      id: `${want}/${kind}`,
      want,
      title,
      content: paste,
    }))
  ),
  ...Object.entries(INLINE_ENGLISH).map(([want, content]) => ({
    group: 'inline English',
    id: want,
    want,
    title: REPORTS[want][0],
    content,
  })),
  ...ENGLISH_QUOTING.map(([id, title, content]) => ({
    group: 'English quoting',
    id,
    want: 'en',
    title,
    content,
  })),
  ...CLOSE_PAIRS.map(([want, title, content]) => ({
    group: 'close pairs',
    id: want,
    want,
    title,
    content,
  })),
]

describe('the detector over a corpus of mixed posts', () => {
  it('has every paste kind under every language in both report shapes', () => {
    expect(Object.keys(PASTES)).toHaveLength(15)
    expect(Object.keys(REPORTS)).toHaveLength(25)
    expect(cases).toHaveLength(786)
  })

  it('never names a wrong language, and names enough right ones', async () => {
    const right = new Map<string, number>()
    const wrong: string[] = []
    for (const c of cases) {
      const got = await detectPostLanguage({ title: c.title, content: c.content })
      if (got === c.want) right.set(c.group, (right.get(c.group) ?? 0) + 1)
      else if (got !== null) wrong.push(`${c.group} ${c.id}: ${got}`)
    }
    expect(wrong).toEqual([])
    // Reports with a sentence of their own are often named from it.
    expect(right.get('report') ?? 0).toBeGreaterThanOrEqual(60)
    expect(right.get('inline English') ?? 0).toBeGreaterThanOrEqual(4)
    expect(right.get('close pairs') ?? 0).toBeGreaterThanOrEqual(3)
  })
})
