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

const { getLanguageConfig, updateLanguageConfig, getHelpCenterConfig, parseLanguageConfig } =
  await import('../settings.service')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT language_config FROM settings LIMIT 0`)
  },
})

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
      mainLanguage: 'de',
      translatePosts: false,
      changelogLanguages: [],
    })
    expect(parseLanguageConfig(null, null)).toEqual({
      mainLanguage: 'en',
      translatePosts: false,
      changelogLanguages: [],
    })
    expect(parseLanguageConfig('{"mainLanguage":"xx"}', 'fr')).toEqual({
      mainLanguage: 'fr',
      translatePosts: false,
      changelogLanguages: [],
    })
    expect(parseLanguageConfig('{"mainLanguage":"pt-BR"}')).toEqual({
      mainLanguage: 'pt-br',
      translatePosts: false,
      changelogLanguages: [],
    })
  })

  it('ignores a stored visitor rule from before the main language became only a default', () => {
    expect(parseLanguageConfig('{"mainLanguage":"de","visitorLanguage":"main"}')).toEqual({
      mainLanguage: 'de',
      translatePosts: false,
      changelogLanguages: [],
    })
  })

  it('keeps each supported changelog language once', () => {
    expect(
      parseLanguageConfig('{"mainLanguage":"en","changelogLanguages":["de","xx","DE",3,"fr"]}')
        .changelogLanguages
    ).toEqual(['de', 'fr'])
    expect(parseLanguageConfig('{"changelogLanguages":"de"}').changelogLanguages).toEqual([])
  })
})

describe.skipIf(!fixture.available)('the workspace languages', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('starts from the help center default, so existing workspaces keep what they have', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: ['fr'] })
    expect(await getLanguageConfig('fresh')).toEqual({
      mainLanguage: 'en',
      translatePosts: false,
      changelogLanguages: [],
    })
  })

  it('changes the main language and the help center default together', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: ['fr'] })

    const next = await updateLanguageConfig({ mainLanguage: 'de', changelogLanguages: [] })

    expect(next).toEqual({ mainLanguage: 'de', translatePosts: false, changelogLanguages: [] })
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

    await updateLanguageConfig({ mainLanguage: 'de', changelogLanguages: [] })

    const [row] = await testDb.select({ value: settings.languageConfig }).from(settings).limit(1)
    expect(JSON.parse(row.value ?? '{}')).toEqual({
      mainLanguage: 'de',
      translatePosts: false,
      changelogLanguages: [],
    })
  })

  it('swaps in an extra help center language, and the old main language takes its place in the extra languages', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: ['de', 'fr'] })

    await updateLanguageConfig({ mainLanguage: 'de', changelogLanguages: [] })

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

    await updateLanguageConfig({ mainLanguage: 'de', changelogLanguages: [] })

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
    expect(await updateLanguageConfig({ translatePosts: true, changelogLanguages: [] })).toEqual({
      mainLanguage: 'en',
      translatePosts: true,
      changelogLanguages: [],
    })
    await updateLanguageConfig({ mainLanguage: 'de' })
    expect(await getLanguageConfig('fresh')).toEqual({
      mainLanguage: 'de',
      translatePosts: true,
      changelogLanguages: [],
    })
    await updateLanguageConfig({ translatePosts: false, changelogLanguages: [] })
    expect(await getLanguageConfig('fresh')).toEqual({
      mainLanguage: 'de',
      translatePosts: false,
      changelogLanguages: [],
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
    await updateLanguageConfig({ translatePosts: true, changelogLanguages: [] })
    expect(await queued()).toBe(before + 1)
    // Already on, or turned off: nothing more.
    await updateLanguageConfig({ translatePosts: true, changelogLanguages: [] })
    await updateLanguageConfig({ translatePosts: false, changelogLanguages: [] })
    expect(await queued()).toBe(before + 1)
  })

  it('refuses to turn feedback post translation on without an AI model', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    ai.model = null
    try {
      await expect(
        updateLanguageConfig({ translatePosts: true, changelogLanguages: [] })
      ).rejects.toMatchObject({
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
    await expect(
      updateLanguageConfig({ translatePosts: true, changelogLanguages: [] })
    ).rejects.toBeInstanceOf(EntitlementRequiredError)
    expect((await getLanguageConfig('fresh')).translatePosts).toBe(false)
  })

  it("keeps the changelog's languages when the main language changes, less the new main language", async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    await updateLanguageConfig({ changelogLanguages: ['de', 'fr'] })

    expect(await updateLanguageConfig({ mainLanguage: 'es' })).toEqual({
      mainLanguage: 'es',
      translatePosts: false,
      changelogLanguages: ['de', 'fr'],
    })
    expect(await updateLanguageConfig({ mainLanguage: 'de' })).toEqual({
      mainLanguage: 'de',
      translatePosts: false,
      changelogLanguages: ['fr'],
    })
    expect(await getLanguageConfig('fresh')).toEqual({
      mainLanguage: 'de',
      translatePosts: false,
      changelogLanguages: ['fr'],
    })
  })

  it('refuses a changelog language list that repeats a language or names the main language', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    await expect(updateLanguageConfig({ changelogLanguages: ['de', 'de'] })).rejects.toMatchObject({
      code: 'CHANGELOG_LANGUAGE_DUPLICATE',
    })
    await expect(updateLanguageConfig({ changelogLanguages: ['en'] })).rejects.toMatchObject({
      code: 'CHANGELOG_LANGUAGE_IS_MAIN',
    })
    await expect(updateLanguageConfig({ changelogLanguages: ['xx'] })).rejects.toMatchObject({
      code: 'UNSUPPORTED_LANGUAGE',
    })
  })

  it('refuses a language the product does not have', async () => {
    await storeHelpCenterLocales({ default: 'en', additional: [] })
    await expect(updateLanguageConfig({ mainLanguage: 'xx' })).rejects.toBeInstanceOf(
      ValidationError
    )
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
