// @vitest-environment node
/**
 * The REST and MCP side of changelog languages, against the real database
 * (rolled back per test): Markdown in and out, a page of entries read in one
 * language in one query, and each version's summary with whether it is behind
 * its entry.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/settings/supported-languages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/supported-languages')>()),
  getSupportedLanguages: async () => ({ defaultLanguage: 'en', extra: ['de', 'fr'] }),
}))

import { changelogEntries, changelogEntryTranslations, eq } from '@/lib/server/db'
import { createId, type ChangelogId } from '@quackback/ids'
import {
  changelogEntriesInLanguage,
  changelogTranslationSummariesFor,
  parseChangelogLocale,
  readChangelogTranslation,
  removeChangelogTranslation,
  writeChangelogTranslation,
} from '../changelog-translation-api'

const A = createId('changelog') as ChangelogId
const B = createId('changelog') as ChangelogId

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogEntryTranslations.id }).from(changelogEntryTranslations).limit(0)
  },
})

describe('parseChangelogLocale', () => {
  it('takes a product language in any case and refuses the rest', () => {
    expect(parseChangelogLocale('PT-BR')).toBe('pt-br')
    expect(() => parseChangelogLocale('xx')).toThrow(/not a supported language/)
  })
})

describe.skipIf(!fixture.available)('changelog languages for the API', () => {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(changelogEntries).values([
      { id: A, title: 'Dark mode', content: 'Dark mode is here.' },
      { id: B, title: 'Faster search', content: 'Search is faster.' },
    ])
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('writes Markdown, reads it back, and says when the entry moved on', async () => {
    const written = await writeChangelogTranslation(A, 'de', {
      title: 'Dunkelmodus',
      content: 'Der **Dunkelmodus** ist da.',
    })
    expect(written).toMatchObject({
      locale: 'de',
      status: 'draft',
      needsUpdate: false,
      check: null,
    })
    expect(written.content).toContain('**Dunkelmodus**')

    await testDb.update(changelogEntries).set({ textRevision: 2 }).where(eq(changelogEntries.id, A))
    expect(await readChangelogTranslation(A, 'de')).toMatchObject({ needsUpdate: true })
    const summaries = await changelogTranslationSummariesFor([A, B])
    expect(summaries.get(A)).toEqual([expect.objectContaining({ locale: 'de', needsUpdate: true })])
    expect(summaries.get(B)).toBeUndefined()

    await removeChangelogTranslation(A, 'de')
    await expect(removeChangelogTranslation(A, 'de')).rejects.toMatchObject({
      code: 'CHANGELOG_TRANSLATION_NOT_FOUND',
    })
  })

  it('reads an entry in a language that was removed as its own text', async () => {
    await testDb.insert(changelogEntryTranslations).values({
      changelogEntryId: A,
      locale: 'es',
      title: 'Modo oscuro',
      content: 'Ya.',
      status: 'published',
      sourceRevision: 1,
    })
    const entry = {
      id: A,
      title: 'Dark mode',
      content: 'Dark mode is here.',
      contentJson: null,
      locale: 'en',
    }
    expect((await changelogEntriesInLanguage([entry], 'es')).get(A)).toMatchObject({
      title: 'Dark mode',
      language: 'en',
      fellBack: true,
    })
  })

  it('reads a page in one language: published versions only, flagged where it fell back', async () => {
    await writeChangelogTranslation(A, 'de', {
      title: 'Dunkelmodus',
      content: 'Da.',
      status: 'published',
    })
    await writeChangelogTranslation(B, 'de', { title: 'Schnellere Suche', content: 'Entwurf.' })
    const entries = [
      { id: A, title: 'Dark mode', content: 'Dark mode is here.', contentJson: null, locale: 'en' },
      {
        id: B,
        title: 'Faster search',
        content: 'Search is faster.',
        contentJson: null,
        locale: 'en',
      },
    ]

    const german = await changelogEntriesInLanguage(entries, 'de')
    expect(german.get(A)).toMatchObject({ title: 'Dunkelmodus', language: 'de', fellBack: false })
    expect(german.get(B)).toMatchObject({ title: 'Faster search', language: 'en', fellBack: true })

    const own = await changelogEntriesInLanguage(entries, null)
    expect(own.get(A)).toMatchObject({ title: 'Dark mode', language: 'en', fellBack: false })
    const english = await changelogEntriesInLanguage(entries, 'en')
    expect(english.get(B)).toMatchObject({ language: 'en', fellBack: false })
  })
})
