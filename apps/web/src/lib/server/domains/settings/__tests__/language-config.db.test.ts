/**
 * The workspace's languages against the real settings row (rolled back): the
 * main language defaults to the help center's default, and a change keeps the
 * help center's default language equal to it and moves the help center's
 * content with it (help-center-main-language.db.test.ts covers the move).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { createId, toUuid, type KbArticleId, type PrincipalId, type UserId } from '@quackback/ids'
import {
  eq,
  helpCenterArticles,
  helpCenterCategories,
  principal,
  settings,
  sql,
  user,
} from '@/lib/server/db'
import { ValidationError } from '@/lib/shared/errors'
import { EntitlementRequiredError } from '@/lib/server/errors/entitlement-error'
import { planBillingOn } from '@/lib/server/domains/plan-limits/__tests__/plan-billing'

function withoutAiTranslation() {
  const cloud = planBillingOn('free')
  return {
    ...cloud,
    projection: {
      ...cloud.projection,
      entitlements: { ...cloud.projection.entitlements, aiArticleTranslation: false },
    },
  }
}

const ai = vi.hoisted(() => ({ model: 'gpt-test' as string | null }))
vi.mock('@/lib/server/domains/ai/translate-call', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/ai/translate-call')>()),
  translationModelFor: () => ai.model,
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const { getLanguageConfig, updateLanguageConfig, getHelpCenterConfig, updateHelpCenterConfig } =
  await import('../settings.service')
const { getSupportedLanguages } = await import('../supported-languages')
const { parseLanguageConfig } = await import('../settings.languages')
const { DEFAULT_LANGUAGE_CONFIG } = await import('../settings.types')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT language_config FROM settings LIMIT 0`)
  },
})

afterAll(fixture.close)

async function storeHelpCenterLocales(locales: { default: string; additional: string[] }) {
  const values = { languageConfig: null, helpCenterConfig: JSON.stringify({ locales }) }
  const [row] = await testDb.select({ id: settings.id }).from(settings).limit(1)
  if (row) await testDb.update(settings).set(values)
  else
    await testDb
      .insert(settings)
      .values({ name: 'Acme', slug: `acme-${createId('user')}`, createdAt: new Date(), ...values })
}

describe('parseLanguageConfig', () => {
  it("falls back to the help center's default, then English", () => {
    expect(parseLanguageConfig(null, 'de')).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'de',
      translatePosts: false,
    })
    expect(parseLanguageConfig(null, null)).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'en',
      translatePosts: false,
    })
    expect(parseLanguageConfig('{"mainLanguage":"xx"}', 'fr')).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'fr',
      translatePosts: false,
    })
    expect(parseLanguageConfig('{"mainLanguage":"pt-BR"}')).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'pt-br',
      translatePosts: false,
    })
  })

  it('ignores a stored visitor rule from before the main language became only a default', () => {
    expect(parseLanguageConfig('{"mainLanguage":"de","visitorLanguage":"main"}')).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'de',
      translatePosts: false,
    })
  })

  it('turns a switch on only for a stored true', () => {
    expect(
      parseLanguageConfig('{"translateChangelog":true,"translateConversations":"yes"}')
    ).toMatchObject({ translateChangelog: true, translateConversations: false })
  })
})

describe.skipIf(!fixture.available)('the workspace languages', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)

  it('starts from the help center default, so existing workspaces keep what they have', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: ['fr'] })
    expect(await getLanguageConfig('fresh')).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'en',
      translatePosts: false,
    })
  })

  it('changes the main language and the help center default together', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: ['fr'] })

    const next = await updateLanguageConfig({ mainLanguage: 'de' })

    expect(next).toEqual({ ...DEFAULT_LANGUAGE_CONFIG, mainLanguage: 'de' })
    expect(await getLanguageConfig('fresh')).toEqual(next)
    const helpCenter = await getHelpCenterConfig('fresh')
    expect(helpCenter.locales.default).toBe('de')
    expect(helpCenter.locales.additional).toEqual(['fr'])
  })

  it('drops a stored visitor rule when the languages are next written', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    await testDb
      .update(settings)
      .set({ languageConfig: '{"mainLanguage":"en","visitorLanguage":"main"}' })

    await updateLanguageConfig({ mainLanguage: 'de' })

    const [row] = await testDb.select({ value: settings.languageConfig }).from(settings).limit(1)
    expect(JSON.parse(row.value ?? '{}')).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'de',
      translatePosts: false,
    })
  })

  it('swaps in an extra help center language, and the old main language takes its place in the extra languages', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: ['de', 'fr'] })

    await updateLanguageConfig({ mainLanguage: 'de' })

    expect((await getLanguageConfig('fresh')).mainLanguage).toBe('de')
    const { locales } = await getHelpCenterConfig('fresh')
    expect(locales.default).toBe('de')
    expect(locales.additional).toEqual(['en', 'fr'])
  })

  it('relabels the main-language articles, so search stems them by the new main language', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    const articleId = await seedArticle('Einstellungen öffnen', 'Öffne die Einstellungen.')
    // English rules leave the German word whole.
    expect(await vectorOf(articleId)).toContain("'einstellungen'")

    await updateLanguageConfig({ mainLanguage: 'de' })

    const [row] = await testDb
      .select({ locale: helpCenterArticles.locale })
      .from(helpCenterArticles)
      .where(eq(helpCenterArticles.id, articleId))
    expect(row.locale).toBe('de')
    // German rules stem it, as a German search for "Einstellung" does.
    expect(await vectorOf(articleId)).toContain("'einstell'")
    const [{ hit }] = await testDb.execute<{ hit: boolean }>(sql`
      SELECT search_vector_v2 @@ websearch_to_tsquery('german', 'Einstellung') AS hit
      FROM kb_articles WHERE id = ${toUuid(articleId)}`)
    expect(hit).toBe(true)
  })

  it('turns feedback post translation on and off, and keeps it through a main language change', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    expect(await updateLanguageConfig({ translatePosts: true })).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'en',
      translatePosts: true,
    })
    await updateLanguageConfig({ mainLanguage: 'de' })
    expect(await getLanguageConfig('fresh')).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'de',
      translatePosts: true,
    })
    await updateLanguageConfig({ translatePosts: false })
    expect(await getLanguageConfig('fresh')).toEqual({
      ...DEFAULT_LANGUAGE_CONFIG,
      mainLanguage: 'de',
      translatePosts: false,
    })
  })

  it('queues naming the languages of existing posts when post translation is turned on', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    const queued = async () => {
      const rows = await testDb.execute<{ n: number }>(
        sql`SELECT count(*)::int AS n FROM job_queue WHERE queue = 'post-language-backfill'`
      )
      return rows[0].n
    }
    const before = await queued()
    await updateLanguageConfig({ translatePosts: true })
    expect(await queued()).toBe(before + 1)
    // Already on, or turned off: nothing more.
    await updateLanguageConfig({ translatePosts: true })
    await updateLanguageConfig({ translatePosts: false })
    expect(await queued()).toBe(before + 1)
  })

  it('refuses to turn feedback post translation on without an AI model', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    ai.model = null
    try {
      await expect(updateLanguageConfig({ translatePosts: true })).rejects.toMatchObject({
        code: 'AI_NOT_CONFIGURED',
      })
      expect((await getLanguageConfig('fresh')).translatePosts).toBe(false)
    } finally {
      ai.model = 'gpt-test'
    }
  })

  it('refuses to turn feedback post translation on for a plan without AI translation', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    await testDb.update(settings).set({ cloud: withoutAiTranslation() as never })
    await expect(updateLanguageConfig({ translatePosts: true })).rejects.toBeInstanceOf(
      EntitlementRequiredError
    )
    expect((await getLanguageConfig('fresh')).translatePosts).toBe(false)
  })

  it('refuses a language the product does not have', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    await expect(updateLanguageConfig({ mainLanguage: 'xx' })).rejects.toBeInstanceOf(
      ValidationError
    )
  })
})

describe.skipIf(!fixture.available)('changelog languages stored by an earlier build', () => {
  beforeEach(async () => {
    await fixture.begin()
    await storeHelpCenterLocales({ default: 'en', additional: ['fr'] })
    await testDb.update(settings).set({
      languageConfig:
        '{"mainLanguage":"en","translatePosts":true,"changelogLanguages":["de","xx","fr","DE",3,"en"]}',
    })
  })
  afterEach(fixture.rollback)

  const stored = async () => {
    const [row] = await testDb.select().from(settings).limit(1)
    return {
      language: JSON.parse(row.languageConfig ?? '{}'),
      locales: JSON.parse(row.helpCenterConfig ?? '{}').locales,
    }
  }

  it('join the supported languages after the help center ones, with their pages closed', async () => {
    expect(await getSupportedLanguages('fresh')).toEqual({
      defaultLanguage: 'en',
      extra: ['fr', 'de'],
    })
    const { locales } = await getHelpCenterConfig('fresh')
    expect(locales).toMatchObject({ additional: ['fr', 'de'], open: ['fr'] })
  })

  it.each([
    ['a help center write', () => updateHelpCenterConfig({ homepageTitle: 'Acme' })],
    ['a language write', () => updateLanguageConfig({ translateChangelog: true })],
  ])('are stored in the one list by %s, so a removed one stays removed', async (_, write) => {
    await write()
    expect((await stored()).language).not.toHaveProperty('changelogLanguages')
    expect((await stored()).language).toMatchObject({ mainLanguage: 'en', translatePosts: true })
    expect((await stored()).locales).toMatchObject({ additional: ['fr', 'de'], open: ['fr'] })

    const { locales } = await getHelpCenterConfig('fresh')
    await updateHelpCenterConfig({ locales: { ...locales, additional: ['fr'] } })
    expect((await getSupportedLanguages('fresh')).extra).toEqual(['fr'])
  })

  it('swap in like any other supported language', async () => {
    await updateLanguageConfig({ mainLanguage: 'de' })
    expect(await getSupportedLanguages('fresh')).toEqual({
      defaultLanguage: 'de',
      extra: ['fr', 'en'],
    })
  })
})

async function seedArticle(title: string, content: string): Promise<KbArticleId> {
  const userId = createId('user') as UserId
  await testDb.insert(user).values({ id: userId, name: 'Editor', email: `${userId}@example.com` })
  const principalId = createId('principal') as PrincipalId
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role: 'admin', type: 'user', createdAt: new Date() })
  const categoryId = createId('kb_category')
  await testDb
    .insert(helpCenterCategories)
    .values({ id: categoryId as never, slug: `c-${categoryId}`, name: 'Allgemein' })
  const articleId = createId('kb_article') as KbArticleId
  await testDb.insert(helpCenterArticles).values({
    id: articleId,
    categoryId: categoryId as never,
    slug: `a-${articleId}`,
    title,
    content,
    principalId,
  } as never)
  return articleId
}

async function vectorOf(articleId: KbArticleId): Promise<string> {
  const [row] = await testDb.execute<{ v: string }>(
    sql`SELECT search_vector_v2::text AS v FROM kb_articles WHERE id = ${toUuid(articleId)}`
  )
  return row.v
}
