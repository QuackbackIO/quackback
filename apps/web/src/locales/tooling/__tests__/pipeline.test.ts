import { describe, expect, it } from 'vitest'
import {
  batchKeys,
  buildPrompt,
  consistencyWarnings,
  loadGuide,
  parseAnswer,
  pendingKeys,
  referenceLanguage,
  translateLanguage,
  type ChatMessage,
} from '../pipeline'
import { LANGUAGES } from '@/lib/shared/languages'

const en = {
  'portal.a.title': 'Posts',
  'portal.a.count': '{count, plural, one {# post} other {# posts}}',
  'portal.b.save': 'Save changes',
  'admin.c.save': 'Save changes',
}

/** A model that answers from a table of attempts: the n-th call gets answers[n]. */
function scripted(answers: Record<string, string>[]) {
  const calls: ChatMessage[][] = []
  const model = async (messages: ChatMessage[]) => {
    calls.push(messages)
    return JSON.stringify(answers[calls.length - 1] ?? {})
  }
  return { model, calls }
}

describe('the translation pipeline', () => {
  it('drafts only the keys a catalogue lacks or has empty, under the chosen prefixes', () => {
    expect(pendingKeys(en, { 'portal.a.title': 'Beiträge', 'portal.b.save': ' ' })).toEqual([
      'portal.a.count',
      'portal.b.save',
      'admin.c.save',
    ])
    expect(pendingKeys(en, {}, ['admin.'])).toEqual(['admin.c.save'])
  })

  it('batches whole screens together, never over the batch size', () => {
    const keys = [
      ...Array.from({ length: 50 }, (_, i) => `admin.inbox.list.k${i}`),
      ...Array.from({ length: 50 }, (_, i) => `admin.inbox.detail.k${i}`),
      ...Array.from({ length: 170 }, (_, i) => `admin.people.list.k${i}`),
    ]
    const batches = batchKeys(keys, 80)
    expect(batches.every((batch) => batch.length <= 80)).toBe(true)
    expect(batches.flat()).toEqual(keys)
    // The list's 50 keys stay together rather than share a batch with the detail's.
    expect(batches[0]).toEqual(keys.slice(0, 50))
  })

  it('accepts drafts that pass the checks, retries a failed one with its problem, then lists it for review', async () => {
    const { model, calls } = scripted([
      {
        'portal.a.title': 'Wpisy',
        'portal.a.count': '{count, plural, one {# wpis} other {# wpisów}}',
        'portal.b.save': 'Zapisz — zmiany',
      },
      {
        'portal.a.count':
          '{count, plural, one {# wpis} few {# wpisy} many {# wpisów} other {# wpisu}}',
        'portal.b.save': 'Zapisz — teraz',
      },
    ])
    const result = await translateLanguage({
      locale: 'pl',
      en,
      keys: ['portal.a.title', 'portal.a.count', 'portal.b.save'],
      model,
    })
    expect(result.accepted).toEqual({
      'portal.a.title': 'Wpisy',
      'portal.a.count':
        '{count, plural, one {# wpis} few {# wpisy} many {# wpisów} other {# wpisu}}',
    })
    expect(result.review).toEqual([
      expect.objectContaining({ key: 'portal.b.save', draft: 'Zapisz — teraz' }),
    ])
    expect(calls).toHaveLength(2)
    // The retry carries only the failed keys, each with its problem.
    const retry = calls[1][1].content
    expect(retry).toContain('portal.a.count')
    expect(retry).toContain('lacks few, many')
    expect(retry).toContain('long dash')
    expect(retry).not.toContain('portal.a.title')
  })

  it('lists a key the model left out', async () => {
    const { model } = scripted([{}, {}])
    const result = await translateLanguage({ locale: 'de', en, keys: ['portal.a.title'], model })
    expect(result.review[0]).toMatchObject({
      key: 'portal.a.title',
      problems: ['no translation in the answer'],
    })
  })

  it('warns when the same English gets two translations', () => {
    const warnings = consistencyWarnings(
      en,
      { 'portal.b.save': 'Speichern', 'admin.c.save': 'Änderungen speichern' },
      { 'admin.c.save': 'Änderungen speichern' }
    )
    expect(warnings[0]).toMatchObject({ key: 'admin.c.save', severity: 'warning' })
  })

  it('tells the model the glossary, conventions, script and reference language', () => {
    const guide = loadGuide('ru')
    expect(guide.terms.find((t) => t.en === 'board')?.translation).toBe('Категория')
    const [system, user] = buildPrompt(
      LANGUAGES.ru,
      guide,
      [{ key: 'portal.a.title', en: 'Posts', reference: 'Дописи' }],
      'Ukrainian'
    )
    expect(system.content).toContain('board: Категория')
    expect(system.content).toContain('Cyrl script')
    expect(system.content).toContain('never "ты"')
    expect(user.content).toContain('"Ukrainian":"Дописи"')
    expect(referenceLanguage('ru', ['uk', 'en'])).toBe('uk')
    expect(referenceLanguage('ru', ['en'])).toBeUndefined()
  })

  it('reads the JSON object out of an answer and drops anything that is not text', () => {
    expect(parseAnswer('Here:\n{"a": "x", "b": 2}\n')).toEqual({ a: 'x' })
    expect(parseAnswer('no json')).toEqual({})
  })
})
