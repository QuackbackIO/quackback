import { describe, expect, it } from 'vitest'
import { pendingKeys } from '../pipeline'
import {
  acceptCommand,
  changedKeys,
  checkAdvice,
  checkSources,
  compactEntry,
  findEnglish,
  formatEdits,
  isSmallEdit,
  planStale,
  planAccept,
  planWrite,
  pruneLock,
  recordSources,
  recordedHash,
  seedLock,
  sourceHash,
  staleKeys,
  unrecordedKeys,
  wordDiff,
  type SourceLock,
} from '../sources'

const LOCALES = ['de', 'fr', 'pl']

const before = {
  'admin.post.delete': 'Delete this post',
  'admin.post.title': 'Posts',
  'admin.post.count': '{count, plural, one {# post} other {# posts}}',
}
const de = {
  'admin.post.delete': 'Diesen Beitrag löschen',
  'admin.post.title': 'Beiträge',
  'admin.post.count': '{count, plural, one {# Beitrag} other {# Beiträge}}',
}

describe('the source hash', () => {
  it('is 8 hex digits of the SHA-256 of the exact English', () => {
    // sha256("Posts") starts with these digits; any other text gives another hash.
    expect(sourceHash('Posts')).toBe('a80811cf')
    expect(sourceHash('Posts')).toMatch(/^[0-9a-f]{8}$/)
    expect(sourceHash('Posts ')).not.toBe(sourceHash('Posts'))
    expect(sourceHash('posts')).not.toBe(sourceHash('Posts'))
  })
})

describe('the source lock', () => {
  it('is seeded with one hash per key, so an unchanged catalogue has nothing stale', () => {
    const lock = seedLock(before)
    expect(lock['admin.post.title']).toBe(sourceHash('Posts'))
    for (const locale of LOCALES) {
      expect(staleKeys(before, lock, locale)).toEqual([])
      expect(unrecordedKeys(before, lock, locale)).toEqual([])
    }
  })

  it('finds a key stale in every language once its English changes, and only that key', () => {
    const lock = seedLock(before)
    const after = { ...before, 'admin.post.delete': 'Delete this post forever' }
    for (const locale of LOCALES)
      expect(staleKeys(after, lock, locale)).toEqual(['admin.post.delete'])
  })

  it('reports a key with no hash as unrecorded, not stale', () => {
    const after = { ...before, 'admin.post.new': 'New post' }
    const lock = seedLock(before)
    expect(staleKeys(after, lock, 'de')).toEqual([])
    expect(unrecordedKeys(after, lock, 'de')).toEqual(['admin.post.new'])
  })

  it('records one language as current while the others stay stale, and back to one hash when all catch up', () => {
    const after = { ...before, 'admin.post.delete': 'Delete this post forever' }
    const oldHash = sourceHash(before['admin.post.delete'])
    const newHash = sourceHash(after['admin.post.delete'])

    const one = recordSources(seedLock(before), after, LOCALES, [
      { key: 'admin.post.delete', locale: 'de' },
    ])
    expect(one['admin.post.delete']).toEqual({ '*': oldHash, de: newHash })
    expect(staleKeys(after, one, 'de')).toEqual([])
    expect(staleKeys(after, one, 'fr')).toEqual(['admin.post.delete'])

    const all = recordSources(
      one,
      after,
      LOCALES,
      ['fr', 'pl'].map((locale) => ({ key: 'admin.post.delete', locale }))
    )
    expect(all['admin.post.delete']).toBe(newHash)
    expect(Object.keys(all)).toEqual(Object.keys(after))
  })

  it("keeps a language with no hash out of a new key's entry", () => {
    const after = { ...before, 'admin.post.new': 'New post' }
    const lock = recordSources(seedLock(before), after, LOCALES, [
      { key: 'admin.post.new', locale: 'de' },
    ])
    expect(lock['admin.post.new']).toEqual({ de: sourceHash('New post') })
    expect(recordedHash(lock, 'admin.post.new', 'fr')).toBeUndefined()
    // en.json's order: the new key goes last, after the keys before it.
    expect(Object.keys(lock).at(-1)).toBe('admin.post.new')
  })

  it('compacts per-language hashes to the shortest entry', () => {
    expect(compactEntry({ de: 'a', fr: 'a', pl: 'a' }, LOCALES)).toBe('a')
    expect(compactEntry({ de: 'b', fr: 'a', pl: 'a' }, LOCALES)).toEqual({ '*': 'a', de: 'b' })
    expect(compactEntry({}, LOCALES)).toBeUndefined()
  })

  it('drops keys en.json no longer has', () => {
    const lock: SourceLock = { ...seedLock(before), 'admin.gone': 'deadbeef' }
    expect(Object.keys(pruneLock(lock, before))).toEqual(Object.keys(before))
  })

  it('lists keys added or reworded between two versions of en.json', () => {
    const after = {
      'admin.post.delete': 'Delete this post forever',
      'admin.post.title': 'Posts',
      'admin.post.new': 'New post',
    }
    expect(changedKeys(before, after)).toEqual(['admin.post.delete', 'admin.post.new'])
  })
})

describe('the old English', () => {
  it('is the newest version in history whose hash the lock recorded', () => {
    const history = [
      { 'admin.post.delete': 'Delete this post forever' },
      { 'admin.post.delete': 'Delete this post' },
      { 'admin.post.delete': 'Remove post' },
    ]
    expect(findEnglish('admin.post.delete', sourceHash('Delete this post'), history)).toBe(
      'Delete this post'
    )
    expect(findEnglish('admin.post.delete', 'ffffffff', history)).toBeUndefined()
  })
})

describe('a small edit', () => {
  it('changes a few words and keeps the ICU structure', () => {
    expect(isSmallEdit('Delete this post', 'Delete this post forever')).toBe(true)
    expect(isSmallEdit('Delete this post', 'Delete this ticket')).toBe(true)
    expect(
      isSmallEdit(
        'Only admins can see {count, plural, one {# note} other {# notes}}',
        'Only admins and owners can see {count, plural, one {# note} other {# notes}}'
      )
    ).toBe(true)
  })

  it('is not a rewrite, a new one-word message, or a change of placeholders or tags', () => {
    expect(isSmallEdit('Save', 'Publish')).toBe(false)
    expect(isSmallEdit('Delete this post', 'Archive every reply in the thread')).toBe(false)
    expect(isSmallEdit('Hello {name}, welcome back', 'Hello {person}, welcome back')).toBe(false)
    expect(isSmallEdit('Read the <b>guide</b> first', 'Read the guide first')).toBe(false)
  })

  it('shows the change word by word', () => {
    expect(wordDiff('Delete this post', 'Delete this ticket forever')).toBe(
      'Delete this [-post-] {+ticket forever+}'
    )
  })
})

describe('re-queueing stale keys', () => {
  const after = {
    ...before,
    'admin.post.delete': 'Delete this post forever',
    'admin.post.title': 'Your feedback',
  }
  const history = [before]
  const oldEnglish = (key: string, hash: string) => findEnglish(key, hash, history)

  it('drafts a rewritten key again, and gives a small edit to a person with the old and new English', () => {
    const { redraft, edits } = planStale({
      en: after,
      lock: seedLock(before),
      locale: 'de',
      catalogue: de,
      oldEnglish,
    })
    expect(redraft).toEqual(['admin.post.title'])
    expect(edits).toEqual([
      {
        key: 'admin.post.delete',
        locale: 'de',
        was: 'Delete this post',
        now: 'Delete this post forever',
        translation: 'Diesen Beitrag löschen',
      },
    ])
    expect(formatEdits(edits)).toBe(
      [
        'admin.post.delete',
        '  English was: Delete this post',
        '  English now: Delete this post forever',
        '  change:      Delete this post {+forever+}',
        '  de: Diesen Beitrag löschen',
      ].join('\n')
    )
  })

  it('drafts a small edit again when the old English cannot be found', () => {
    const { redraft, edits } = planStale({
      en: after,
      lock: seedLock(before),
      locale: 'de',
      catalogue: de,
      oldEnglish: () => undefined,
    })
    expect(redraft).toEqual(['admin.post.delete', 'admin.post.title'])
    expect(edits).toEqual([])
  })

  it('puts the keys to draft again in the queue beside the missing ones', () => {
    const catalogue = { ...de, 'admin.post.count': '' }
    const { redraft } = planStale({
      en: after,
      lock: seedLock(before),
      locale: 'de',
      catalogue,
      prefixes: ['admin.post.t'],
      oldEnglish,
    })
    expect(redraft).toEqual(['admin.post.title'])
    expect(pendingKeys(after, catalogue, [], redraft)).toEqual([
      'admin.post.title',
      'admin.post.count',
    ])
    // Without stale keys, only the missing or empty ones.
    expect(pendingKeys(after, catalogue)).toEqual(['admin.post.count'])
  })

  it('leaves nothing to do once the drafts are recorded', () => {
    const lock = recordSources(seedLock(before), after, LOCALES, [
      { key: 'admin.post.delete', locale: 'de' },
      { key: 'admin.post.title', locale: 'de' },
    ])
    expect(planStale({ en: after, lock, locale: 'de', catalogue: de, oldEnglish })).toEqual({
      redraft: [],
      edits: [],
    })
  })
})

describe('the pull request check', () => {
  const base = before
  const reworded = { ...before, 'admin.post.delete': 'Delete this post forever' }

  it('fails on a key whose English the pull request rewords while a language is stale', () => {
    const lock = recordSources(seedLock(base), reworded, LOCALES, [
      { key: 'admin.post.delete', locale: 'de' },
    ])
    const result = checkSources({ en: reworded, lock, locales: LOCALES, base })
    expect(result.stale).toEqual([{ key: 'admin.post.delete', locales: ['fr', 'pl'] }])
    expect(result.warnStale).toEqual([])
  })

  it('passes once the pull request records every language as translated from the new English', () => {
    const lock = recordSources(
      seedLock(base),
      reworded,
      LOCALES,
      LOCALES.map((locale) => ({ key: 'admin.post.delete', locale }))
    )
    expect(checkSources({ en: reworded, lock, locales: LOCALES, base })).toEqual({
      stale: [],
      added: [],
      reworded: [],
      warnStale: [],
      warnUnrecorded: [],
      orphans: [],
    })
  })

  it('fails on a key the pull request adds without a hash', () => {
    const added = { ...before, 'admin.post.new': 'New post' }
    const result = checkSources({ en: added, lock: seedLock(base), locales: LOCALES, base })
    expect(result.added).toEqual([{ key: 'admin.post.new', locales: LOCALES }])
    expect(result.reworded).toEqual([])
  })

  it('only warns about keys left stale or unhashed before the pull request', () => {
    // Main already holds the reworded English and a new key, with the old lock.
    const main = { ...reworded, 'admin.post.new': 'New post' }
    const result = checkSources({ en: main, lock: seedLock(before), locales: LOCALES, base: main })
    expect(result.stale).toEqual([])
    expect(result.added).toEqual([])
    expect(result.reworded).toEqual([])
    expect(result.warnStale.map(({ key }) => key)).toEqual(['admin.post.delete'])
    expect(result.warnUnrecorded.map(({ key }) => key)).toEqual(['admin.post.new'])
  })

  it('fails nothing when the base English cannot be read', () => {
    const result = checkSources({ en: reworded, lock: seedLock(before), locales: LOCALES })
    expect(result.stale).toEqual([])
    expect(result.warnStale.map(({ key }) => key)).toEqual(['admin.post.delete'])
  })
})

/**
 * A key main holds with no source hash, whose English a pull request
 * rewords. The German still says the old English, so recording it as
 * translated from the new English would hide a wrong translation.
 */
describe('a reworded key with no source hash', () => {
  const mainEn = { ...before, 'portal.help.title': 'Help & Support' }
  const mainLock = seedLock(before)
  const prEn = { ...before, 'portal.help.title': 'Report a security problem' }
  const catalogues = {
    de: { ...de, 'portal.help.title': 'Hilfe & Support' },
    fr: { 'portal.help.title': 'Aide et support' },
    pl: { 'portal.help.title': 'Pomoc i wsparcie' },
  }

  it('fails the check as reworded, not as added', () => {
    const result = checkSources({ en: prEn, lock: mainLock, locales: LOCALES, base: mainEn })
    expect(result.reworded).toEqual([{ key: 'portal.help.title', locales: LOCALES }])
    expect(result.added).toEqual([])
  })

  it('is advised to fix the translations and accept them, never to run --write', () => {
    const result = checkSources({ en: prEn, lock: mainLock, locales: LOCALES, base: mainEn })
    const advice = checkAdvice(result)
    expect(advice).toContain('bun run i18n:sources --accept <key>')
    expect(advice).not.toContain('--write')
    // The translate tool drafts stale and missing keys only, so it would do nothing here.
    expect(advice).not.toContain('i18n:translate')
  })

  it('is not recorded by --write, so the German "Hilfe & Support" never counts as current', () => {
    const plan = planWrite({
      en: prEn,
      lock: mainLock,
      locales: LOCALES,
      catalogues,
      base: mainEn,
    })
    expect(plan.refused).toEqual(['portal.help.title'])
    expect(plan.translated).toEqual([])
    const lock = recordSources(mainLock, prEn, LOCALES, plan.translated)
    expect(recordedHash(lock, 'portal.help.title', 'de')).toBeUndefined()
  })

  it('is recorded by --write only when forced', () => {
    const plan = planWrite({
      en: prEn,
      lock: mainLock,
      locales: LOCALES,
      catalogues,
      base: mainEn,
      force: true,
    })
    expect(plan.refused).toEqual([])
    expect(plan.translated).toContainEqual({ key: 'portal.help.title', locale: 'de' })
  })

  it('is recorded by an explicit --accept once the translations are fixed', () => {
    const plan = planAccept({
      en: prEn,
      lock: mainLock,
      locales: LOCALES,
      catalogues,
      targets: ['portal.help.title'],
    })
    expect(plan.unmatched).toEqual([])
    expect(plan.accepted).toEqual(LOCALES.map((locale) => ({ key: 'portal.help.title', locale })))
  })

  it('is accepted only in the languages that have a translation', () => {
    const plan = planAccept({
      en: prEn,
      lock: mainLock,
      locales: LOCALES,
      catalogues: { ...catalogues, fr: {} },
      targets: ['portal.help.title'],
    })
    expect(plan.accepted.map(({ locale }) => locale)).toEqual(['de', 'pl'])
  })
})

describe('--write', () => {
  const catalogues = { de, fr: de, pl: de }

  it('records a key the change adds, and one main has with the same English but no hash', () => {
    const mainEn = { ...before, 'admin.post.old': 'Old post' }
    const prEn = { ...mainEn, 'admin.post.new': 'New post' }
    const withTranslations = Object.fromEntries(
      LOCALES.map((locale) => [
        locale,
        { ...de, 'admin.post.old': 'Alter Beitrag', 'admin.post.new': 'Neuer Beitrag' },
      ])
    )
    const plan = planWrite({
      en: prEn,
      lock: seedLock(before),
      locales: LOCALES,
      catalogues: withTranslations,
      base: mainEn,
    })
    expect(plan.refused).toEqual([])
    expect(plan.recorded).toEqual(['admin.post.old', 'admin.post.new'])
  })

  it('skips a language with no translation yet', () => {
    const prEn = { ...before, 'admin.post.new': 'New post' }
    const plan = planWrite({
      en: prEn,
      lock: seedLock(before),
      locales: LOCALES,
      catalogues: { ...catalogues, de: { ...de, 'admin.post.new': 'Neuer Beitrag' } },
      base: before,
    })
    expect(plan.translated).toEqual([{ key: 'admin.post.new', locale: 'de' }])
  })
})

describe('--accept', () => {
  const after = { ...before, 'admin.post.delete': 'Delete this post forever' }
  const catalogues = { de, fr: de, pl: de }

  it('accepts a stale key in the named languages only', () => {
    const plan = planAccept({
      en: after,
      lock: seedLock(before),
      locales: LOCALES,
      catalogues,
      targets: ['admin.post.delete'],
      only: ['de'],
    })
    expect(plan.accepted).toEqual([{ key: 'admin.post.delete', locale: 'de' }])
  })

  it('reports a key or prefix that matched nothing, such as a typo', () => {
    const plan = planAccept({
      en: after,
      lock: seedLock(before),
      locales: LOCALES,
      catalogues,
      targets: ['admin.post.delet', 'admin.post.'],
    })
    expect(plan.unmatched).toEqual(['admin.post.delet'])
    expect(plan.accepted.map(({ key }) => key)).toEqual(LOCALES.map(() => 'admin.post.delete'))
  })

  it('reports a target as unmatched when the named languages are all current', () => {
    const lock = recordSources(seedLock(before), after, LOCALES, [
      { key: 'admin.post.delete', locale: 'de' },
    ])
    const plan = planAccept({
      en: after,
      lock,
      locales: LOCALES,
      catalogues,
      targets: ['admin.post.delete'],
      only: ['de'],
    })
    expect(plan.unmatched).toEqual(['admin.post.delete'])
    expect(plan.accepted).toEqual([])
  })

  it('is suggested with the languages a person was shown', () => {
    expect(acceptCommand('admin.post.delete', ['de', 'fr'], LOCALES)).toBe(
      'bun run i18n:sources --accept admin.post.delete --locale de --locale fr'
    )
    expect(acceptCommand('admin.post.delete', LOCALES, LOCALES)).toBe(
      'bun run i18n:sources --accept admin.post.delete'
    )
  })
})

describe('the check advice', () => {
  it('suggests --write for an added key only, and no command that drafts every language', () => {
    const added = { ...before, 'admin.post.new': 'New post' }
    const advice = checkAdvice(
      checkSources({ en: added, lock: seedLock(before), locales: LOCALES, base: before })
    )
    expect(advice).toContain('bun run i18n:sources --write')
    expect(advice).not.toContain('--accept')
    expect(advice).not.toContain('--missing')
  })

  it('points a stale key at --accept or a one-key draft', () => {
    const reworded = { ...before, 'admin.post.delete': 'Delete this post forever' }
    const advice = checkAdvice(
      checkSources({ en: reworded, lock: seedLock(before), locales: LOCALES, base: before })
    )
    expect(advice).toContain('bun run i18n:sources --accept <key>')
    expect(advice).toContain('bun run i18n:translate --locale <code> --keys <key>')
    expect(advice).not.toContain('--write')
    expect(advice).not.toContain('--missing')
  })

  it('is empty when nothing fails', () => {
    expect(
      checkAdvice(
        checkSources({ en: before, lock: seedLock(before), locales: LOCALES, base: before })
      )
    ).toBe('')
  })
})

describe('lock entries for deleted keys', () => {
  it('are reported by the check', () => {
    const lock: SourceLock = { ...seedLock(before), 'admin.gone': 'deadbeef' }
    expect(checkSources({ en: before, lock, locales: LOCALES, base: before }).orphans).toEqual([
      'admin.gone',
    ])
  })
})
