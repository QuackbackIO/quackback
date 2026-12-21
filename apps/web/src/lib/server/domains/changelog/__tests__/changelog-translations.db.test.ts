// @vitest-environment node
/**
 * Changelog entries in more than one language, against the real database
 * (rolled back per test): an entry is written in the main language, its
 * versions in other languages each have their own draft or published state,
 * a version made from older text needs an update, and the public reads give
 * a reader the published version in their language, else the entry's own
 * text, flagged only when the changelog offers the reader's language.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const languages = vi.hoisted(() => ({
  mainLanguage: 'en',
  extra: ['de', 'fr'] as string[],
}))
vi.mock('@/lib/server/domains/settings/supported-languages', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/supported-languages')>()),
  getSupportedLanguages: async () => ({
    defaultLanguage: languages.mainLanguage,
    extra: languages.extra,
  }),
}))
vi.mock('@/lib/server/domains/settings/settings.service', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.service')>()),
  getMainLanguage: async () => languages.mainLanguage,
  isFeatureEnabled: async () => true,
  getPortalConfig: async () => ({ access: { visibility: 'public' } }),
}))
vi.mock('@/lib/server/domains/settings/settings.changelog', () => ({
  getChangelogSettings: async () => ({ audience: 'public' }),
}))
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: async () => null,
}))
vi.mock('@/lib/server/events/dispatch', () => ({
  buildEventActor: () => ({ type: 'service', displayName: 'test' }),
  dispatchChangelogPublished: vi.fn(),
}))

import { changelogEntries, changelogEntryTranslations, eq, principal } from '@/lib/server/db'
import { createId, type ChangelogId, type PrincipalId } from '@quackback/ids'
import { ANONYMOUS_ACTOR } from '@/lib/server/policy/types'
import { createChangelog, updateChangelog } from '../changelog.service'
import { getPublicChangelogById, listPublicChangelogs } from '../changelog.public'
import { changelogReaderFor } from '../changelog-reader-version'
import {
  deleteChangelogTranslation,
  getChangelogLanguageOverview,
  getChangelogVersionForLocale,
  markChangelogTranslationCurrent,
  setChangelogTranslationStatus,
  upsertChangelogTranslation,
} from '../changelog-translations.service'
import { changelogTranslationsExporter } from '@/lib/server/domains/export/entities/changelog'

const run = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
const ENTRY = createId('changelog') as ChangelogId

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: changelogEntryTranslations.id }).from(changelogEntryTranslations).limit(0)
  },
})

async function revision(): Promise<number> {
  const [row] = await testDb
    .select({ textRevision: changelogEntries.textRevision })
    .from(changelogEntries)
    .where(eq(changelogEntries.id, ENTRY))
  return row!.textRevision
}

describe.skipIf(!fixture.available)('changelog entries in more than one language', () => {
  beforeEach(async () => {
    await fixture.begin()
    languages.mainLanguage = 'en'
    languages.extra = ['de', 'fr']
    await testDb.insert(changelogEntries).values({
      id: ENTRY,
      title: `Dark mode ${run}`,
      content: 'Dark mode is here.',
      publishedAt: new Date(Date.now() - 60_000),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('stamps a new entry with the main language', async () => {
    languages.mainLanguage = 'de'
    const author = createId('principal') as PrincipalId
    await testDb.insert(principal).values({ id: author, createdAt: new Date() })
    const created = await createChangelog(
      { title: `Neu ${run}`, content: 'Text.', publishState: { type: 'draft' } },
      { principalId: author, name: 'Autor' }
    )
    expect(created.locale).toBe('de')
  })

  it('writes a draft, publishes it, and lists where each language stands', async () => {
    const draft = await upsertChangelogTranslation(ENTRY, {
      locale: 'de',
      title: 'Dunkelmodus',
      content: 'Der Dunkelmodus ist da.',
    })
    expect(draft).toMatchObject({ status: 'draft', sourceRevision: 1 })
    expect(draft.sourceText).toEqual({ title: `Dark mode ${run}`, content: 'Dark mode is here.' })
    expect(draft.contentJson).not.toBeNull()

    let overview = await getChangelogLanguageOverview(ENTRY)
    expect(overview.languages).toEqual([
      { locale: 'de', state: 'draft', title: 'Dunkelmodus' },
      { locale: 'fr', state: 'missing', title: null },
    ])

    await setChangelogTranslationStatus(ENTRY, 'de', 'published')
    overview = await getChangelogLanguageOverview(ENTRY)
    expect(overview.languages[0]).toMatchObject({ locale: 'de', state: 'published' })

    await deleteChangelogTranslation(ENTRY, 'de')
    overview = await getChangelogLanguageOverview(ENTRY)
    expect(overview.languages[0]).toMatchObject({ locale: 'de', state: 'missing' })
  })

  it('refuses a version in the entry’s own language or one the changelog does not offer', async () => {
    await expect(
      upsertChangelogTranslation(ENTRY, { locale: 'en', title: 'x', content: 'x' })
    ).rejects.toMatchObject({ code: 'TRANSLATION_IN_OWN_LANGUAGE' })
    await expect(
      upsertChangelogTranslation(ENTRY, { locale: 'es', title: 'x', content: 'x' })
    ).rejects.toMatchObject({ code: 'CHANGELOG_LANGUAGE_NOT_OFFERED' })
    await expect(setChangelogTranslationStatus(ENTRY, 'fr', 'published')).rejects.toMatchObject({
      code: 'CHANGELOG_TRANSLATION_NOT_FOUND',
    })
  })

  it('offers the new main language to an entry written in the old one', async () => {
    languages.mainLanguage = 'es'
    languages.extra = ['fr']
    const overview = await getChangelogLanguageOverview(ENTRY)
    expect(overview.locale).toBe('en')
    expect(overview.languages.map((l) => l.locale)).toEqual(['es', 'fr'])
    await expect(
      upsertChangelogTranslation(ENTRY, { locale: 'es', title: 'Modo oscuro', content: 'Ya.' })
    ).resolves.toMatchObject({ locale: 'es' })
  })

  it('moves the text revision only when the title or body changes, which flags published versions', async () => {
    await upsertChangelogTranslation(ENTRY, {
      locale: 'de',
      title: 'Dunkelmodus',
      content: 'Der Dunkelmodus ist da.',
      status: 'published',
    })

    await updateChangelog(ENTRY, { title: `Dark mode ${run}`, content: 'Dark mode is here.' })
    await updateChangelog(ENTRY, { announceOnLauncher: false })
    expect(await revision()).toBe(1)
    expect((await getChangelogLanguageOverview(ENTRY)).languages[0]!.state).toBe('published')

    await updateChangelog(ENTRY, { title: `Dark mode, everywhere ${run}` })
    expect(await revision()).toBe(2)
    expect((await getChangelogLanguageOverview(ENTRY)).languages[0]!.state).toBe('needs_update')

    // Saving the version's words again leaves it behind until a person marks it.
    await upsertChangelogTranslation(ENTRY, {
      locale: 'de',
      title: 'Dunkelmodus überall',
      content: 'Der Dunkelmodus ist da.',
    })
    expect((await getChangelogLanguageOverview(ENTRY)).languages[0]!.state).toBe('needs_update')

    const marked = await markChangelogTranslationCurrent(ENTRY, 'de')
    expect(marked.sourceRevision).toBe(2)
    expect(marked.sourceText?.title).toBe(`Dark mode, everywhere ${run}`)
    expect((await getChangelogLanguageOverview(ENTRY)).languages[0]!.state).toBe('published')
  })

  it('gives the email the published version in a language, and the entry’s own text for a draft', async () => {
    await upsertChangelogTranslation(ENTRY, {
      locale: 'de',
      title: 'Dunkelmodus',
      content: 'Der Dunkelmodus ist da.',
      status: 'published',
    })
    await upsertChangelogTranslation(ENTRY, { locale: 'fr', title: 'Mode sombre', content: 'Ici.' })

    expect(await getChangelogVersionForLocale(ENTRY, 'de')).toMatchObject({
      title: 'Dunkelmodus',
      locale: 'de',
      translated: true,
    })
    expect(await getChangelogVersionForLocale(ENTRY, 'fr')).toMatchObject({
      title: `Dark mode ${run}`,
      locale: 'en',
      translated: false,
    })
  })

  describe('public reads', () => {
    beforeEach(async () => {
      await upsertChangelogTranslation(ENTRY, {
        locale: 'de',
        title: 'Dunkelmodus',
        content: 'Der Dunkelmodus ist da.',
        status: 'published',
      })
      await upsertChangelogTranslation(ENTRY, {
        locale: 'fr',
        title: 'Mode sombre',
        content: 'Ici.',
      })
    })

    async function listed(locale: string | null) {
      const result = await listPublicChangelogs(
        { limit: 50 },
        ANONYMOUS_ACTOR,
        await changelogReaderFor(locale)
      )
      return result.items.find((item) => item.id === ENTRY)
    }

    it('shows a reader the published version in their language', async () => {
      expect(await listed('de')).toMatchObject({
        title: 'Dunkelmodus',
        content: 'Der Dunkelmodus ist da.',
        locale: 'de',
        fellBack: false,
      })
      const detail = await getPublicChangelogById(
        ENTRY,
        ANONYMOUS_ACTOR,
        await changelogReaderFor('de')
      )
      expect(detail).toMatchObject({ title: 'Dunkelmodus', locale: 'de', fellBack: false })
    })

    it('keeps a draft from readers: they get the entry’s own text, flagged', async () => {
      expect(await listed('fr')).toMatchObject({
        title: `Dark mode ${run}`,
        locale: 'en',
        fellBack: true,
      })
      const detail = await getPublicChangelogById(
        ENTRY,
        ANONYMOUS_ACTOR,
        await changelogReaderFor('fr')
      )
      expect(detail).toMatchObject({ title: `Dark mode ${run}`, locale: 'en', fellBack: true })
    })

    it('does not flag a reader whose language the changelog does not offer, or one in the entry’s language', async () => {
      expect(await listed('es')).toMatchObject({ locale: 'en', fellBack: false })
      expect(await listed('en')).toMatchObject({ title: `Dark mode ${run}`, fellBack: false })
      expect(await listed(null)).toMatchObject({ title: `Dark mode ${run}`, fellBack: false })
    })

    it('stops showing a version once its language leaves the changelog', async () => {
      languages.extra = ['fr']
      expect(await listed('de')).toMatchObject({ title: `Dark mode ${run}`, fellBack: false })
    })
  })

  it('exports each version with its entry', async () => {
    await upsertChangelogTranslation(ENTRY, { locale: 'de', title: 'Dunkelmodus', content: 'Da.' })
    const rows = await changelogTranslationsExporter.fetchPage(0, 1000)
    const mine = rows.filter((row) => row.changelogEntryId === ENTRY)
    expect(mine).toHaveLength(1)
    expect(changelogTranslationsExporter.serialize(mine[0]!)).toContain(
      ',de,"Dunkelmodus","Da.",draft,'
    )
  })
})
