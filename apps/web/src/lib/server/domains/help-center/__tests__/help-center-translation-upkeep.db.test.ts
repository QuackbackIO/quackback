/**
 * Automatic translation upkeep against the real tables and job_queue (rolled
 * back): a text change on a published article queues one job per language
 * and revision, the job gives a translation behind its article an update
 * that waits beside its unchanged live text, and the daily catch-up queues
 * only translations still behind. A discarded update is not made again for
 * the same version unless a person asks.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type KbArticleId, type PrincipalId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  eq,
  helpCenterArticleTranslations,
  helpCenterArticles,
  helpCenterCategories,
  helpCenterTranslationFailures,
  inArray,
  principal,
  sql,
} from '@/lib/server/db'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const state = vi.hoisted(() => ({
  enabled: true,
  modelCalls: 0,
  additional: ['de', 'fr'],
  fail: false,
  held: [] as string[],
  model: 'test-model' as string | null,
  exhausted: false,
}))

vi.mock('@/lib/server/domains/ai/ai-budget', () => ({
  getAiBudgetStatus: async () => ({
    cap: 1000,
    used: 0,
    exhausted: state.exhausted,
    window: { kind: 'month', start: new Date(0), end: new Date(Date.now() + 86_400_000) },
  }),
}))
vi.mock('@/lib/server/config', () => ({
  config: { openaiApiKey: 'test-key', openaiBaseUrl: 'http://127.0.0.1:9/v1' },
}))
vi.mock('@/lib/server/domains/ai/models', () => ({ getChatModel: () => state.model }))
vi.mock('@/lib/server/domains/ai/usage-middleware', () => ({
  createUsageLoggingMiddleware: () => ({ name: 'ai-usage-logging' }),
}))
vi.mock('@tanstack/ai-openai/compatible', () => ({ openaiCompatibleText: () => ({}) }))
vi.mock('@tanstack/ai', () => ({
  chat: async () => {
    state.modelCalls++
    if (state.fail) throw new Error('model returned nothing usable')
    return { title: 'Erstattungen (KI)', content: 'Wie Erstattungen jetzt funktionieren.' }
  },
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', () => ({
  isFeatureLive: async () => true,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.locales', () => ({
  heldHelpCenterLocales: async () => state.held,
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getHelpCenterConfig: async () => ({
    autoTranslate: { enabled: state.enabled, protectedTerms: [], fixedTranslations: {} },
    locales: { default: 'en', additional: state.additional, chrome: {} },
  }),
  getMainLanguage: async () => 'en',
}))
vi.mock('../help-center-embedding.service', () => ({ generateArticleEmbedding: async () => true }))
vi.mock('@/lib/server/content/rehost-images', () => ({
  rehostExternalImages: async (json: unknown) => json,
}))

const { updateArticle } = await import('../help-center.article.service')
const { runHelpCenterTranslate, HELP_CENTER_TRANSLATE_QUEUE } =
  await import('../help-center-translate-queue')
const { automaticTranslationOn, queueTranslationUpkeep, runTranslationCatchUp } =
  await import('../help-center-translation-upkeep')
const { discardPendingTranslationUpdate, getArticleTranslationOverview } =
  await import('../help-center-translation-versions.service')
const { listFailedTranslationLocales } = await import('../help-center-translation-failures')
const { deleteArticleTranslation } = await import('../help-center-translations.service')
const { runArticleTranslation } = await import('../help-center-auto-translate.service')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.execute(sql`SELECT payload FROM job_queue LIMIT 0`)
    await db
      .select({ r: helpCenterArticleTranslations.pendingSourceRevision })
      .from(helpCenterArticleTranslations)
      .limit(0)
    await db.select().from(helpCenterTranslationFailures).limit(0)
  },
})

function job(payload: Record<string, unknown>): ClaimedJob {
  return {
    id: '0',
    jobId: 'job_test',
    queue: HELP_CENTER_TRANSLATE_QUEUE,
    dedupeKey: null,
    payload,
    workspaceKey: null,
    attempts: 1,
    maxAttempts: 3,
    leaseToken: 'lease',
    lockedUntil: new Date(Date.now() + 60_000),
    runAt: new Date(),
  }
}

let author: PrincipalId

async function seedArticle(opts: { published?: boolean } = {}): Promise<KbArticleId> {
  const categoryId = createId('kb_category')
  await testDb
    .insert(helpCenterCategories)
    .values({ id: categoryId as never, slug: `c-${categoryId}`, name: 'General' })
  const id = createId('kb_article') as KbArticleId
  await testDb.insert(helpCenterArticles).values({
    id,
    categoryId: categoryId as never,
    slug: `a-${id}`,
    title: 'Refunds',
    content: 'How refunds work.',
    principalId: author,
    publishedAt: opts.published === false ? null : new Date(),
  } as never)
  return id
}

async function translate(articleId: KbArticleId, locale: string, sourceRevision = 1) {
  await testDb.insert(helpCenterArticleTranslations).values({
    articleId,
    locale,
    title: 'Erstattungen',
    content: 'Von Hand geschrieben.',
    status: 'published',
    sourceRevision,
  })
}

async function queuedFor(articleId: string) {
  const result = await testDb.execute(sql`
    SELECT payload->>'locale' AS locale, dedupe_key FROM job_queue
    WHERE queue = ${HELP_CENTER_TRANSLATE_QUEUE} AND status = 'pending'
      AND payload->>'articleId' = ${articleId}
    ORDER BY 1
  `)
  return Array.from(result as unknown as Iterable<{ locale: string; dedupe_key: string }>)
}

async function translation(articleId: KbArticleId, locale: string) {
  const [row] = await testDb
    .select()
    .from(helpCenterArticleTranslations)
    .where(
      and(
        eq(helpCenterArticleTranslations.articleId, articleId),
        eq(helpCenterArticleTranslations.locale, locale)
      )
    )
  return row
}

describe.skipIf(!fixture.available)('automatic translation upkeep', () => {
  beforeEach(async () => {
    await fixture.begin()
    state.enabled = true
    state.modelCalls = 0
    state.additional = ['de', 'fr']
    state.fail = false
    state.held = []
    state.model = 'test-model'
    state.exhausted = false
    author = createId('principal') as PrincipalId
    await testDb.insert(principal).values({ id: author, createdAt: new Date() })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('a text change on a published article queues each language once per revision', async () => {
    const id = await seedArticle()
    await updateArticle(id, { title: 'Refunds and returns' })
    await vi.waitFor(async () => expect(await queuedFor(id)).toHaveLength(2))
    expect(await queuedFor(id)).toEqual([
      { locale: 'de', dedupe_key: `upkeep:${id}:de:2` },
      { locale: 'fr', dedupe_key: `upkeep:${id}:fr:2` },
    ])

    // The same text again is the same revision: nothing new is queued.
    await queueTranslationUpkeep({ id, locale: 'en', textRevision: 2, publishedAt: new Date() })
    expect(await queuedFor(id)).toHaveLength(2)
  })

  it('queues nothing while "Translate automatically" is off', async () => {
    state.enabled = false
    const id = await seedArticle()
    await queueTranslationUpkeep({ id, locale: 'en', textRevision: 2, publishedAt: new Date() })
    expect(await queuedFor(id)).toEqual([])
  })

  it('the job leaves the live text and adds an update waiting for review', async () => {
    const id = await seedArticle()
    await translate(id, 'de')
    await testDb
      .update(helpCenterArticles)
      .set({ textRevision: 2 })
      .where(eq(helpCenterArticles.id, id))
    const before = await translation(id, 'de')

    await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'de' }))

    const after = await translation(id, 'de')
    expect(after).toMatchObject({
      title: before.title,
      content: before.content,
      status: 'published',
      sourceRevision: 1,
      updatedAt: before.updatedAt,
      pendingTitle: 'Erstattungen (KI)',
      pendingContent: 'Wie Erstattungen jetzt funktionieren.',
      pendingSourceRevision: 2,
      checkResult: { ok: true, problems: [] },
    })
    expect(after.pendingSourceText?.title).toBe('Refunds')

    // Run again: the update for this version is already waiting.
    await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'de' }))
    expect(state.modelCalls).toBe(1)
  })

  it('the job makes a draft for a missing language, recording the version it came from', async () => {
    const id = await seedArticle()
    await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'fr' }))
    expect(await translation(id, 'fr')).toMatchObject({
      title: 'Erstattungen (KI)',
      status: 'draft',
      sourceRevision: 1,
      checkResult: { ok: true },
    })
  })

  it('the catch-up queues only published translations behind their article, once a day', async () => {
    const behind = await seedArticle()
    await translate(behind, 'de')
    await translate(behind, 'fr', 2)
    const waiting = await seedArticle()
    await translate(waiting, 'de')
    await testDb
      .update(helpCenterArticleTranslations)
      .set({ pendingTitle: 'x', pendingSourceRevision: 2 })
      .where(eq(helpCenterArticleTranslations.articleId, waiting))
    const draftArticle = await seedArticle({ published: false })
    await translate(draftArticle, 'de')
    const missing = await seedArticle()
    await testDb
      .update(helpCenterArticles)
      .set({ textRevision: 2 })
      .where(inArray(helpCenterArticles.id, [behind, waiting, draftArticle, missing]))

    const now = new Date('2026-11-28T03:40:00Z')
    expect(await runTranslationCatchUp(now)).toBe(1)
    expect(await queuedFor(behind)).toEqual([
      { locale: 'de', dedupe_key: `catch-up:${behind}:de:2:2026-11-28` },
    ])
    expect(await queuedFor(waiting)).toEqual([])
    expect(await queuedFor(draftArticle)).toEqual([])
    expect(await queuedFor(missing)).toEqual([])

    await runTranslationCatchUp(now)
    expect(await queuedFor(behind)).toHaveLength(1)
  })

  describe('a discarded update', () => {
    async function discardedAtRevision2(): Promise<KbArticleId> {
      const id = await seedArticle()
      await translate(id, 'de')
      await testDb
        .update(helpCenterArticles)
        .set({ textRevision: 2 })
        .where(eq(helpCenterArticles.id, id))
      await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'de' }))
      await discardPendingTranslationUpdate(id, 'de')
      return id
    }

    it('is not queued by the next catch-up, and a queued job makes no model call', async () => {
      const id = await discardedAtRevision2()
      expect(state.modelCalls).toBe(1)

      expect(await runTranslationCatchUp(new Date('2026-11-29T03:40:00Z'))).toBe(0)
      expect(await queuedFor(id)).toEqual([])

      await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'de' }))
      expect(state.modelCalls).toBe(1)
      expect((await translation(id, 'de')).pendingTitle).toBeNull()
    })

    it('is made again once the article changes after the discard', async () => {
      const id = await discardedAtRevision2()
      await testDb
        .update(helpCenterArticles)
        .set({ textRevision: 3 })
        .where(eq(helpCenterArticles.id, id))

      expect(await runTranslationCatchUp(new Date('2026-11-29T03:40:00Z'))).toBe(1)
      await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'de' }))
      expect(state.modelCalls).toBe(2)
      expect(await translation(id, 'de')).toMatchObject({
        pendingTitle: 'Erstattungen (KI)',
        pendingSourceRevision: 3,
      })
    })

    it('is made again when a person asks for it', async () => {
      const id = await discardedAtRevision2()
      const outcome = await runArticleTranslation(id, 'de', { mode: 'request' })
      expect(outcome).toMatchObject({ kind: 'update' })
      expect(state.modelCalls).toBe(2)
      expect((await translation(id, 'de')).pendingTitle).toBe('Erstattungen (KI)')
    })
  })

  describe('a job that runs after the setup changed', () => {
    it('makes no draft once "Translate automatically" is off, but a person can still ask', async () => {
      const id = await seedArticle()
      state.enabled = false
      await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'fr' }))
      await runHelpCenterTranslate(
        job({ type: 'translate-article', articleId: id, locale: 'fr', paused: true })
      )
      expect(state.modelCalls).toBe(0)
      expect(await translation(id, 'fr')).toBeUndefined()

      const outcome = await runArticleTranslation(id, 'fr', { mode: 'request' })
      expect(outcome).toMatchObject({ kind: 'draft' })
      expect(state.modelCalls).toBe(1)
    })

    it('makes no draft in a language the help center no longer offers', async () => {
      const id = await seedArticle()
      state.additional = ['de']
      await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'fr' }))
      expect(state.modelCalls).toBe(0)
      expect(await translation(id, 'fr')).toBeUndefined()
    })

    it('never translates an article into its own language', async () => {
      const id = await seedArticle()
      await testDb
        .update(helpCenterArticles)
        .set({ locale: 'de' })
        .where(eq(helpCenterArticles.id, id))
      await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'de' }))
      expect(state.modelCalls).toBe(0)
      expect(await translation(id, 'de')).toBeUndefined()
      expect(await runArticleTranslation(id, 'de', { mode: 'request' })).toMatchObject({
        kind: 'skipped',
        reason: 'own_language',
      })
    })
  })

  describe('a failed automatic translation', () => {
    const DAY = 86_400_000
    const day0 = Date.UTC(2026, 10, 1, 3, 40)
    const at = (d: number) => new Date(day0 + d * DAY)

    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(at(0))
    })
    afterEach(() => {
      vi.useRealTimers()
    })

    /** Run every queued translate job once, as the worker would. */
    async function drain() {
      const result = await testDb.execute(sql`
        DELETE FROM job_queue
        WHERE queue = ${HELP_CENTER_TRANSLATE_QUEUE} AND status = 'pending'
        RETURNING payload
      `)
      const rows = Array.from(result as unknown as Iterable<{ payload: Record<string, unknown> }>)
      for (const row of rows) await runHelpCenterTranslate(job(row.payload))
    }

    /** The days of `days` on which the catch-up and its jobs made a model call. */
    async function daysWithCalls(days: number[]): Promise<number[]> {
      const called: number[] = []
      for (const d of days) {
        vi.setSystemTime(at(d))
        const before = state.modelCalls
        await runTranslationCatchUp(at(d))
        await drain()
        if (state.modelCalls > before) called.push(d)
      }
      return called
    }

    async function failure(articleId: KbArticleId, locale: string) {
      const [row] = await testDb
        .select()
        .from(helpCenterTranslationFailures)
        .where(
          and(
            eq(helpCenterTranslationFailures.articleId, articleId),
            eq(helpCenterTranslationFailures.locale, locale)
          )
        )
      return row
    }

    /** A published article at revision 2 whose German translation is at 1; upkeep ran on day 0. */
    async function behindAndFailedOnDay0(): Promise<KbArticleId> {
      state.additional = ['de']
      state.fail = true
      const id = await seedArticle()
      await translate(id, 'de')
      await testDb
        .update(helpCenterArticles)
        .set({ textRevision: 2 })
        .where(eq(helpCenterArticles.id, id))
      await queueTranslationUpkeep({ id, locale: 'en', textRevision: 2, publishedAt: new Date() })
      await drain()
      expect(state.modelCalls).toBe(1)
      return id
    }

    it('an update is retried 1, 3 and 7 days after its failures, not every day', async () => {
      const id = await behindAndFailedOnDay0()
      expect(await daysWithCalls([1, 2, 3, 4, 5, 11, 12])).toEqual([1, 4, 11])
      expect(await failure(id, 'de')).toMatchObject({ sourceRevision: 2, failures: 4 })
      expect((await failure(id, 'de')).nextRetryAt).toEqual(new Date(Date.UTC(2026, 10, 12 + 30)))
    })

    it('a failed first draft is retried on the same schedule and written once the AI recovers', async () => {
      state.additional = ['de']
      state.fail = true
      const id = await seedArticle()
      await queueTranslationUpkeep({ id, locale: 'en', textRevision: 1, publishedAt: new Date() })
      await drain()
      expect(state.modelCalls).toBe(1)
      expect(await translation(id, 'de')).toBeUndefined()

      expect(await daysWithCalls([1, 2, 3, 4])).toEqual([1, 4])
      expect(await translation(id, 'de')).toBeUndefined()

      state.fail = false
      expect(await daysWithCalls([5, 10, 11])).toEqual([11])
      expect(await translation(id, 'de')).toMatchObject({
        status: 'draft',
        title: 'Erstattungen (KI)',
      })
      expect(await failure(id, 'de')).toBeUndefined()
    })

    it('still never queues a language that was never attempted', async () => {
      const id = await seedArticle()
      expect(await runTranslationCatchUp(at(1))).toBe(0)
      expect(await queuedFor(id)).toEqual([])
    })

    it('a new article revision is tried at once and counts its failures from 1', async () => {
      const id = await behindAndFailedOnDay0()
      expect(await daysWithCalls([1, 4])).toEqual([1, 4])
      expect(await failure(id, 'de')).toMatchObject({ sourceRevision: 2, failures: 3 })

      await testDb
        .update(helpCenterArticles)
        .set({ textRevision: 3 })
        .where(eq(helpCenterArticles.id, id))
      expect(await daysWithCalls([5])).toEqual([5])
      expect(await failure(id, 'de')).toMatchObject({ sourceRevision: 3, failures: 1 })
      expect((await failure(id, 'de')).nextRetryAt).toEqual(new Date(Date.UTC(2026, 10, 7)))
    })

    it('a translation a person deletes is not drafted again', async () => {
      const id = await behindAndFailedOnDay0()
      await deleteArticleTranslation(id, 'de')
      expect(await runTranslationCatchUp(at(1))).toBe(0)
      expect(await queuedFor(id)).toEqual([])
    })

    it('items waiting for their retry do not keep an older item out of the batch', async () => {
      const categoryId = createId('kb_category')
      await testDb
        .insert(helpCenterCategories)
        .values({ id: categoryId as never, slug: `c-${categoryId}`, name: 'General' })
      const waiting = Array.from({ length: 200 }, () => createId('kb_article') as KbArticleId)
      await testDb.insert(helpCenterArticles).values(
        waiting.map((id) => ({
          id,
          categoryId: categoryId as never,
          slug: `a-${id}`,
          title: 'Refunds',
          content: 'How refunds work.',
          principalId: author,
          publishedAt: new Date(),
          textRevision: 2,
        })) as never
      )
      await testDb.insert(helpCenterArticleTranslations).values(
        waiting.map((articleId) => ({
          articleId,
          locale: 'de',
          title: 'Erstattungen',
          content: 'Von Hand.',
          sourceRevision: 1,
        }))
      )
      await testDb.insert(helpCenterTranslationFailures).values(
        waiting.map((articleId) => ({
          articleId,
          locale: 'de',
          sourceRevision: 2,
          failures: 2,
          nextRetryAt: at(3),
        }))
      )
      const older = await seedArticle()
      await translate(older, 'de')
      await testDb
        .update(helpCenterArticles)
        .set({ textRevision: 2, updatedAt: new Date(day0 - 30 * DAY) })
        .where(eq(helpCenterArticles.id, older))

      expect(await runTranslationCatchUp(at(1))).toBe(1)
      expect(await queuedFor(older)).toHaveLength(1)
    })

    it('a person asking for a translation ignores the schedule and is not counted', async () => {
      const id = await behindAndFailedOnDay0()
      const recorded = await failure(id, 'de')
      expect(recorded).toMatchObject({ failures: 1 })

      // Not due yet: the request still calls the model.
      expect(await runArticleTranslation(id, 'de', { mode: 'request' })).toMatchObject({
        kind: 'skipped',
        reason: 'failed',
      })
      expect(state.modelCalls).toBe(2)
      expect(await failure(id, 'de')).toEqual(recorded)

      // Due: a failed automatic run would count here; a request does not.
      vi.setSystemTime(at(1))
      expect(await runArticleTranslation(id, 'de', { mode: 'request' })).toMatchObject({
        kind: 'skipped',
        reason: 'failed',
      })
      expect(state.modelCalls).toBe(3)
      expect(await failure(id, 'de')).toEqual(recorded)

      state.fail = false
      expect(await runArticleTranslation(id, 'de', { mode: 'request' })).toMatchObject({
        kind: 'update',
      })
      expect(await failure(id, 'de')).toBeUndefined()
    })

    it('a failed "Translate with AI" on a missing language records no failure', async () => {
      state.additional = ['de']
      state.fail = true
      const id = await seedArticle()
      expect(await runArticleTranslation(id, 'de', { mode: 'request' })).toMatchObject({
        kind: 'skipped',
        reason: 'failed',
      })
      expect(state.modelCalls).toBe(1)
      expect(await failure(id, 'de')).toBeUndefined()
    })

    it('two failing jobs on one day count as one failure', async () => {
      const id = await behindAndFailedOnDay0()
      await runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale: 'de' }))
      expect(state.modelCalls).toBe(2)
      expect(await failure(id, 'de')).toMatchObject({ failures: 1 })
      expect((await failure(id, 'de')).nextRetryAt).toEqual(new Date(Date.UTC(2026, 10, 2)))
    })

    it('a job that makes no AI call records no failure', async () => {
      state.additional = ['de', 'fr']
      state.held = ['fr']
      const id = await seedArticle()
      const run = (locale: string) =>
        runHelpCenterTranslate(job({ type: 'translate-article', articleId: id, locale }))

      await run('fr')
      state.model = null
      await run('de')
      state.model = 'test-model'
      state.exhausted = true
      await run('de')
      state.exhausted = false
      state.enabled = false
      await run('de')

      expect(state.modelCalls).toBe(0)
      expect(await failure(id, 'fr')).toBeUndefined()
      expect(await failure(id, 'de')).toBeUndefined()
    })

    it('the catch-up queues nothing in a held language or without an AI model', async () => {
      state.additional = ['de', 'fr']
      state.held = ['fr']
      const id = await seedArticle()
      await translate(id, 'fr')
      await testDb
        .update(helpCenterArticles)
        .set({ textRevision: 2 })
        .where(eq(helpCenterArticles.id, id))
      expect(await runTranslationCatchUp(at(1))).toBe(0)

      await translate(id, 'de')
      state.model = null
      expect(await runTranslationCatchUp(at(1))).toBe(0)
      expect(await automaticTranslationOn()).toBe(false)
      expect(await queuedFor(id)).toEqual([])
    })

    it('the editor shows the failure only at the current revision and until a translation is written', async () => {
      const id = await behindAndFailedOnDay0()
      const failed = async () =>
        (
          await getArticleTranslationOverview(
            id,
            ['de'],
            [],
            await listFailedTranslationLocales(id)
          )
        )[0].autoTranslateFailed
      expect(await failed()).toBe(true)

      await testDb
        .update(helpCenterArticles)
        .set({ textRevision: 3 })
        .where(eq(helpCenterArticles.id, id))
      expect(await failed()).toBe(false)

      vi.setSystemTime(at(1))
      await runTranslationCatchUp(at(1))
      await drain()
      expect(await failed()).toBe(true)

      state.fail = false
      vi.setSystemTime(at(2))
      await runTranslationCatchUp(at(2))
      await drain()
      expect(await failed()).toBe(false)
      expect(await failure(id, 'de')).toBeUndefined()
    })
  })
})
