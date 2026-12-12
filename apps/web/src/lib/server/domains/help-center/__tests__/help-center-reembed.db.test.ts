import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type KbArticleId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { helpCenterArticles, helpCenterCategories, principal, user, sql, eq } from '@/lib/server/db'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'

const ai = vi.hoisted(() => ({ model: 'embed-small' as string | null }))
const generate = vi.hoisted(() => vi.fn())

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/ai/config', () => ({ getOpenAI: () => ({}) }))
vi.mock('@/lib/server/domains/ai/models', () => ({ getEmbeddingModel: () => ai.model }))
vi.mock('../help-center-embedding.service', () => ({ generateArticleEmbedding: generate }))

import {
  HELP_CENTER_REEMBED_QUEUE,
  queueArticleReembed,
  runHelpCenterReembed,
} from '../help-center-reembed'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: helpCenterArticles.id }).from(helpCenterArticles).limit(0)
  },
})

let author: PrincipalId
let categoryId: ReturnType<typeof createId<'kb_category'>>

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  ai.model = 'embed-small'
  generate.mockReset().mockResolvedValue(true)
  const userId = createId('user') as UserId
  author = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'Ada', email: `${userId}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: author, userId, role: 'admin', type: 'user', createdAt: new Date() })
  await testDb.delete(helpCenterArticles)
  await testDb.execute(sql`DELETE FROM job_queue WHERE queue = ${HELP_CENTER_REEMBED_QUEUE}`)
  const [category] = await testDb
    .insert(helpCenterCategories)
    .values({ name: 'Docs', slug: `docs-${userId}` })
    .returning()
  categoryId = category!.id
})
afterEach(fixture.rollback)
afterAll(fixture.close)

async function article(title: string, extra: Record<string, unknown> = {}): Promise<KbArticleId> {
  const [row] = await testDb
    .insert(helpCenterArticles)
    .values({
      categoryId,
      principalId: author,
      title,
      slug: `${title.toLowerCase()}-${createId('kb_article')}`,
      content: `About ${title}`,
      ...extra,
    })
    .returning()
  return row!.id
}

const embedded = () => ({
  embedding: sql`${`[${Array(1536).fill(0.1).join(',')}]`}::vector`,
  embeddingModel: 'old-model',
})

async function queuedArticleIds(): Promise<string[]> {
  const result = await testDb.execute(sql`
    SELECT payload->>'articleId' AS id FROM job_queue
    WHERE queue = ${HELP_CENTER_REEMBED_QUEUE} AND status = 'pending'
  `)
  return getExecuteRows<{ id: string }>(result)
    .map((row) => row.id)
    .sort()
}

const job = (articleId: string) => ({ payload: { articleId } }) as unknown as ClaimedJob

describe('queueArticleReembed', () => {
  it('queues every article that is not deleted, drafts included', async () => {
    const draft = await article('Draft')
    const published = await article('Published', { publishedAt: new Date(), ...embedded() })
    await article('Gone', { deletedAt: new Date() })

    expect(await queueArticleReembed()).toEqual({ queued: 2 })
    expect(await queuedArticleIds()).toEqual([draft, published].sort())
  })

  it('queues only articles without an embedding for scope missing', async () => {
    const missing = await article('Missing')
    await article('Done', embedded())

    expect(await queueArticleReembed({ scope: 'missing' })).toEqual({ queued: 1 })
    expect(await queuedArticleIds()).toEqual([missing])
  })

  it('queues only the named articles and skips unknown ids', async () => {
    const named = await article('Named')
    await article('Other')

    const result = await queueArticleReembed({
      articleIds: [named, createId('kb_article') as KbArticleId],
    })

    expect(result).toEqual({ queued: 1 })
    expect(await queuedArticleIds()).toEqual([named])
  })

  it('does not queue an article that is already waiting', async () => {
    await article('First')
    await queueArticleReembed()

    expect(await queueArticleReembed()).toEqual({ queued: 0 })
    expect(await queuedArticleIds()).toHaveLength(1)
  })

  it('refuses when no embedding model is configured', async () => {
    await article('First')
    ai.model = null

    await expect(queueArticleReembed()).rejects.toMatchObject({ statusCode: 409 })
    expect(await queuedArticleIds()).toEqual([])
  })
})

describe('runHelpCenterReembed', () => {
  it('embeds the article with its category name', async () => {
    const id = await article('Setup')

    await runHelpCenterReembed(job(id))

    expect(generate).toHaveBeenCalledWith(id, 'Setup', 'About Setup', 'Docs')
  })

  it('fails the job so it is retried when no embedding comes back', async () => {
    const id = await article('Setup')
    generate.mockResolvedValue(false)

    await expect(runHelpCenterReembed(job(id))).rejects.toThrow(/embedding/)
  })

  it('does nothing for an article deleted after it was queued', async () => {
    const id = await article('Setup')
    await testDb
      .update(helpCenterArticles)
      .set({ deletedAt: new Date() })
      .where(eq(helpCenterArticles.id, id))

    await runHelpCenterReembed(job(id))

    expect(generate).not.toHaveBeenCalled()
  })
})
