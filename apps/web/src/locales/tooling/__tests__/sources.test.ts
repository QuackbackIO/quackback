import { describe, expect, it } from 'vitest'
import { pendingKeys } from '../pipeline'
import {
  changedKeys,
  checkSources,
  compactEntry,
  findEnglish,
  formatEdits,
  isSmallEdit,
  planStale,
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
      unrecorded: [],
      warnStale: [],
      warnUnrecorded: [],
    })
  })

  it('fails on a key the pull request adds without a hash', () => {
    const added = { ...before, 'admin.post.new': 'New post' }
    const result = checkSources({ en: added, lock: seedLock(base), locales: LOCALES, base })
    expect(result.unrecorded).toEqual([{ key: 'admin.post.new', locales: LOCALES }])
  })

  it('only warns about keys left stale or unhashed before the pull request', () => {
    // Main already holds the reworded English and a new key, with the old lock.
    const main = { ...reworded, 'admin.post.new': 'New post' }
    const result = checkSources({ en: main, lock: seedLock(before), locales: LOCALES, base: main })
    expect(result.stale).toEqual([])
    expect(result.unrecorded).toEqual([])
    expect(result.warnStale.map(({ key }) => key)).toEqual(['admin.post.delete'])
    expect(result.warnUnrecorded.map(({ key }) => key)).toEqual(['admin.post.new'])
  })

  it('fails nothing when the base English cannot be read', () => {
    const result = checkSources({ en: reworded, lock: seedLock(before), locales: LOCALES })
    expect(result.stale).toEqual([])
    expect(result.warnStale.map(({ key }) => key)).toEqual(['admin.post.delete'])
  })
})
