/**
 * Changing the supported languages against the real settings row (rolled
 * back): which languages' help center pages are open, the plan's cap, and
 * the automatic translations the first language turns on.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type KbArticleId, type KbCategoryId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  changelogEntries,
  changelogEntryTranslations,
  helpCenterArticles,
  helpCenterArticleTranslations,
  helpCenterCategories,
  eq,
  principal,
  settings,
  user,
} from '@/lib/server/db'
import { openHelpCenterLocales } from '@/lib/shared/help-center-url'
import { planBillingOn } from '@/lib/server/domains/plan-limits/__tests__/plan-billing'
import type { ChatFeature } from '@/lib/server/domains/ai/models'

const ai = vi.hoisted(() => ({ without: [] as string[] }))
vi.mock('@/lib/server/domains/ai/translate-call', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/ai/translate-call')>()),
  translationModelFor: (feature: ChatFeature) => (ai.without.includes(feature) ? null : 'gpt-test'),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/cache', async (original) => ({
  ...(await original<typeof import('@/lib/server/cache')>()),
  cacheDel: async () => undefined,
}))

const { getHelpCenterConfig, getLanguageConfig } = await import('../settings.service')
const { getWidgetConfig } = await import('../settings.widget')
const {
  addSupportedLanguage,
  removeGlossaryTerm,
  removeSupportedLanguage,
  saveGlossaryTerm,
  updateLanguages,
} = await import('../supported-languages.write')
const { getLanguageSettingsView } = await import('../language-settings-view')
const { invalidateTierLimitsCache } = await import('../tier-limits.service')
const { publishArticle } =
  await import('@/lib/server/domains/help-center/help-center.article.service')
const { setArticleTranslationStatus } =
  await import('@/lib/server/domains/help-center/help-center-translations.service')

const fixture = await createDbTestFixture()
afterAll(() => fixture.close())

let principalId: PrincipalId
let categoryId: KbCategoryId
beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  ai.without = []
  invalidateTierLimitsCache()
  await testDb.delete(settings)
  await testDb.insert(settings).values({ name: 'Acme', slug: 'acme', createdAt: new Date() })
  const userId = createId('user')
  principalId = createId('principal')
  await testDb.insert(user).values({ id: userId, name: 'Ada', email: `${userId}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  const [category] = await testDb
    .insert(helpCenterCategories)
    .values({ name: 'Guides', slug: `guides-${userId}`, locale: 'en' })
    .returning()
  categoryId = category.id
})
afterEach(() => fixture.rollback())

async function store(values: { helpCenter?: unknown; language?: unknown }) {
  await testDb.update(settings).set({
    helpCenterConfig: JSON.stringify(values.helpCenter ?? {}),
    languageConfig: values.language ? JSON.stringify(values.language) : null,
  })
}

async function article(over: { locale?: string; published?: boolean } = {}): Promise<KbArticleId> {
  const id = createId('kb_article')
  await testDb.insert(helpCenterArticles).values({
    id,
    categoryId,
    principalId,
    title: 'Hello',
    content: 'Hello',
    slug: id,
    locale: over.locale ?? 'en',
    publishedAt: over.published === false ? null : new Date(),
  })
  return id
}

async function translation(
  articleId: KbArticleId,
  locale: string,
  over: { status?: 'draft' | 'published'; pendingTitle?: string } = {}
) {
  await testDb
    .insert(helpCenterArticleTranslations)
    .values({ articleId, locale, title: 'Hallo', content: 'Hallo', status: 'published', ...over })
}

const languages = async () => (await getHelpCenterConfig('fresh')).locales.additional
const open = async () => openHelpCenterLocales((await getHelpCenterConfig('fresh')).locales)

describe('help center pages open to visitors', () => {
  it('a default language round trip opens no language nothing was published in', async () => {
    await article()
    await store({
      helpCenter: {
        locales: { default: 'en', additional: ['fr', 'de'], open: ['fr'], chrome: {} },
      },
    })
    await updateLanguages({ defaultLanguage: 'de' })
    expect(await open()).toEqual(['fr', 'en'])
    await updateLanguages({ defaultLanguage: 'en' })
    expect(await open()).toEqual(['fr'])
  })

  it('are unchanged for a settings row from before there was one list', async () => {
    await store({
      helpCenter: { locales: { default: 'en', additional: ['de', 'fr'] } },
      language: { mainLanguage: 'en', translatePosts: false, changelogLanguages: ['es', 'de'] },
    })
    expect(await languages()).toEqual(['de', 'fr', 'es'])
    expect(await open()).toEqual(['de', 'fr'])

    // Storing the one list keeps them so.
    await updateLanguages({ glossary: [] })
    expect(await languages()).toEqual(['de', 'fr', 'es'])
    expect(await open()).toEqual(['de', 'fr'])
  })

  it('a language added with nothing published stays closed, and the ones before it open', async () => {
    await store({ helpCenter: { locales: { default: 'en', additional: ['de'] } } })
    await addSupportedLanguage('fr')
    expect(await languages()).toEqual(['de', 'fr'])
    expect(await open()).toEqual(['de'])
  })

  it('a language added with a published article opens at once', async () => {
    await translation(await article(), 'fr')
    await article({ locale: 'es' })
    await addSupportedLanguage('fr')
    await addSupportedLanguage('es')
    expect(await open()).toEqual(['fr', 'es'])
  })

  it('a draft translation, or a translation of an unpublished article, opens nothing', async () => {
    await translation(await article(), 'fr', { status: 'draft' })
    await translation(await article({ published: false }), 'es')
    await addSupportedLanguage('fr')
    await addSupportedLanguage('es')
    expect(await open()).toEqual([])
  })

  it('publishing a translation opens its language, which stays open', async () => {
    const id = await article()
    await translation(id, 'fr', { status: 'draft' })
    await addSupportedLanguage('fr')
    await setArticleTranslationStatus(id, 'fr', 'published')
    expect(await open()).toEqual(['fr'])
    await setArticleTranslationStatus(id, 'fr', 'draft')
    await addSupportedLanguage('de')
    expect(await open()).toEqual(['fr'])
  })

  it('publishing an article opens the languages it is translated into', async () => {
    const id = await article({ published: false })
    await translation(id, 'fr')
    await addSupportedLanguage('fr')
    expect(await open()).toEqual([])
    await publishArticle(id)
    expect(await open()).toEqual(['fr'])
  })

  it('a removed language closes, and added again opens only with an article', async () => {
    await store({ helpCenter: { locales: { default: 'en', additional: ['de', 'fr'] } } })
    await translation(await article(), 'de')
    await removeSupportedLanguage('de')
    await removeSupportedLanguage('fr')
    expect(await open()).toEqual([])
    await addSupportedLanguage('fr')
    await addSupportedLanguage('de')
    expect(await open()).toEqual(['de'])
  })

  it('a swapped default language keeps its pages open when it has a published article', async () => {
    await article()
    await store({ helpCenter: { locales: { default: 'en', additional: ['de'] } } })
    await addSupportedLanguage('fr')
    await updateLanguages({ defaultLanguage: 'de' })
    expect(await languages()).toEqual(['en', 'fr'])
    expect(await open()).toEqual(['en'])
  })
})

describe('adding a language', () => {
  it('needs no homepage title', async () => {
    await addSupportedLanguage('fr')
    expect(await languages()).toEqual(['fr'])
  })

  it('that is there already changes nothing', async () => {
    await addSupportedLanguage('fr')
    await addSupportedLanguage('de')
    await addSupportedLanguage('fr')
    expect(await languages()).toEqual(['fr', 'de'])
  })

  it('is refused when it is the default language', async () => {
    await expect(addSupportedLanguage('en')).rejects.toMatchObject({ code: 'HC_LOCALE_IS_DEFAULT' })
  })

  it("is refused past the plan's cap, which counts the default language", async () => {
    await testDb.update(settings).set({ tierLimits: JSON.stringify({ maxHelpCenterLocales: 2 }) })
    invalidateTierLimitsCache()
    await addSupportedLanguage('fr')
    await expect(addSupportedLanguage('de')).rejects.toMatchObject({ code: 'HC_LOCALE_LIMIT' })
    expect(await languages()).toEqual(['fr'])
  })
})

describe('the first language added', () => {
  const automatic = async () => {
    const { automatic } = await getLanguageSettingsView()
    return Object.entries(automatic)
      .filter(([, state]) => state.on)
      .map(([kind]) => kind)
  }

  it('turns on every automatic translation', async () => {
    await addSupportedLanguage('fr')
    expect(await automatic()).toEqual(['articles', 'changelog', 'posts', 'conversations'])
  })

  it('leaves off the ones with no model', async () => {
    ai.without = ['postTranslation', 'inboxTranslation']
    await addSupportedLanguage('fr')
    expect(await automatic()).toEqual(['articles', 'changelog'])
  })

  it('turns on only conversations when the plan has no AI translation', async () => {
    const cloud = planBillingOn('free')
    const { projection } = cloud
    const entitlements = { ...projection.entitlements, aiArticleTranslation: false }
    await testDb.update(settings).set({
      cloud: {
        ...cloud,
        projection: {
          ...projection,
          entitlements,
          planLimits: { ...projection.planLimits, maxHelpCenterLocales: 5 },
        },
      } as never,
    })
    await addSupportedLanguage('fr')
    expect(await automatic()).toEqual(['conversations'])
  })

  it('leaves them alone when one is on already, and for the next language', async () => {
    await updateLanguages({ translateConversations: true })
    await addSupportedLanguage('fr')
    expect(await automatic()).toEqual(['conversations'])
    await updateLanguages({ translateConversations: false })
    await addSupportedLanguage('de')
    expect(await automatic()).toEqual([])
  })
})

describe('turning a translation on', () => {
  it.each([
    ['translateArticles', 'helpCenterTranslate'],
    ['translateChangelog', 'helpCenterTranslate'],
    ['translatePosts', 'postTranslation'],
    ['translateConversations', 'inboxTranslation'],
  ])('%s is refused without its model', async (field, model) => {
    ai.without = [model]
    await expect(updateLanguages({ [field]: true })).rejects.toMatchObject({
      code: 'AI_NOT_CONFIGURED',
    })
  })
})

it('the glossary replaces the stored one', async () => {
  await updateLanguages({ glossary: [{ term: 'Board', translations: { de: 'Tafel' } }] })
  await updateLanguages({ glossary: [{ term: 'Acme', translations: {} }] })
  expect((await getLanguageSettingsView()).glossary).toEqual([{ term: 'Acme', translations: {} }])
})

it('a saved term keeps the terms others changed meanwhile', async () => {
  const terms = async () => (await getLanguageSettingsView()).glossary.map((t) => t.term)
  await saveGlossaryTerm({ term: 'Acme', translations: {} })
  await saveGlossaryTerm({ term: 'Board', translations: {} })
  await saveGlossaryTerm({ term: 'Acme Corp', translations: {} }, 'Acme')
  expect(await terms()).toEqual(['Acme Corp', 'Board'])
  await removeGlossaryTerm('acme corp')
  expect(await terms()).toEqual(['Board'])
})

it('keeps translations added in another tab to the same protected term', async () => {
  await saveGlossaryTerm({ term: 'Weather', translations: {} })
  await saveGlossaryTerm({ term: 'WEATHER', translations: { fr: 'Météo' } }, 'Weather', ['fr'])
  await saveGlossaryTerm({ term: 'Weather', translations: { de: 'Wetter' } }, 'Weather', ['de'])

  expect((await getLanguageSettingsView()).glossary).toEqual([
    { term: 'WEATHER', translations: { fr: 'Météo', de: 'Wetter' } },
  ])
})

it('clears only the edited translation and keeps a deletion across a stale rename', async () => {
  const original = { term: 'Weather', translations: { fr: 'Temps', de: 'Wetter' } }
  await saveGlossaryTerm(original)
  await saveGlossaryTerm(
    { term: 'Weather', translations: { fr: 'Météo', de: 'Wetter' } },
    'Weather',
    ['fr']
  )
  await saveGlossaryTerm({ term: 'Weather', translations: { fr: 'Temps' } }, 'Weather', ['de'])
  await saveGlossaryTerm({ ...original, term: 'Forecast' }, 'Weather', [])

  expect((await getLanguageSettingsView()).glossary).toEqual([
    { term: 'Forecast', translations: { fr: 'Météo' } },
  ])
})

it('does not recreate a glossary term deleted while its translations were being edited', async () => {
  await saveGlossaryTerm({ term: 'Weather', translations: { fr: 'temps' } })
  await removeGlossaryTerm('Weather')

  await expect(
    saveGlossaryTerm({ term: 'Weather', translations: { de: 'Wetter' } }, 'Weather')
  ).resolves.toBe('missing')
  expect((await getLanguageSettingsView()).glossary).toEqual([])
})

it('keeps only the first rename when two editors start with the same term', async () => {
  const saved = { term: 'Climate', translations: { fr: 'climat' } }
  await saveGlossaryTerm({ term: 'Weather', translations: {} })
  expect(await saveGlossaryTerm(saved, 'weather')).toBe('saved')

  await expect(saveGlossaryTerm({ term: 'Forecast', translations: {} }, 'Weather')).resolves.toBe(
    'missing'
  )
  expect((await getLanguageSettingsView()).glossary).toEqual([saved])
})

it('a term is not saved over another of its name', async () => {
  const glossary = [
    { term: 'Acme', translations: {} },
    { term: 'Board', translations: { de: 'Tafel' } },
  ]
  await updateLanguages({ glossary })
  expect(await saveGlossaryTerm({ term: 'board', translations: {} }, 'Acme')).toBe('repeated')
  expect(await saveGlossaryTerm({ term: 'BOARD', translations: {} })).toBe('repeated')
  expect((await getLanguageSettingsView()).glossary).toEqual(glossary)
  expect(await saveGlossaryTerm({ term: 'board', translations: {} }, 'Board')).toBe('saved')
})

it('a full glossary refuses a new term, and still takes a change', async () => {
  const glossary = Array.from({ length: 100 }, (_, i) => ({ term: `t${i}`, translations: {} }))
  await updateLanguages({ glossary })
  await expect(saveGlossaryTerm({ term: 'one more', translations: {} })).rejects.toThrow(
    /at most 100/
  )
  await saveGlossaryTerm({ term: 'T0', translations: { de: 'x' } }, 't0')
  const saved = (await getLanguageSettingsView()).glossary
  expect(saved).toHaveLength(100)
  expect(saved).toContainEqual({ term: 'T0', translations: { de: 'x' } })
})

it('a new default language takes the messenger texts with it', async () => {
  await addSupportedLanguage('de')
  await testDb.update(settings).set({
    widgetConfig: JSON.stringify({
      messenger: { welcomeMessage: 'Hi' },
      translations: { de: { welcomeMessage: 'Hallo' } },
    }),
  })
  await updateLanguages({ defaultLanguage: 'de' })
  const config = await getWidgetConfig('fresh')
  expect(config.messenger?.welcomeMessage).toBe('Hallo')
  expect(config.translations).toMatchObject({ en: { welcomeMessage: 'Hi' } })
  expect(config.translations).not.toHaveProperty('de')
})

it('counts the translations waiting for a review, by language', async () => {
  await addSupportedLanguage('fr')
  await addSupportedLanguage('de')
  const id = await article()
  await translation(id, 'fr', { status: 'draft' })
  await translation(id, 'de', { pendingTitle: 'Neu' })
  await translation(await article(), 'fr')
  const behind = await article()
  await translation(behind, 'de')
  await testDb
    .update(helpCenterArticles)
    .set({ textRevision: 9 })
    .where(eq(helpCenterArticles.id, behind))
  const entryId = createId('changelog')
  await testDb
    .insert(changelogEntries)
    .values({ id: entryId, title: 'New', content: 'New', principalId, locale: 'en' })
  await testDb.insert(changelogEntryTranslations).values({
    changelogEntryId: entryId,
    locale: 'fr',
    title: 'Neuf',
    content: 'Neuf',
    status: 'draft',
  })
  const { languages } = await getLanguageSettingsView()
  expect(languages.map(({ language, toReview }) => [language, toReview])).toEqual([
    ['fr', { articles: 1, changelog: 1 }],
    ['de', { articles: 2, changelog: 0 }],
  ])
})

it('switches an unrelated write leaves as they are', async () => {
  await updateLanguages({ translateChangelog: true })
  await updateLanguages({ translatePosts: true })
  expect(await getLanguageConfig('fresh')).toMatchObject({
    translateChangelog: true,
    translatePosts: true,
  })
})
