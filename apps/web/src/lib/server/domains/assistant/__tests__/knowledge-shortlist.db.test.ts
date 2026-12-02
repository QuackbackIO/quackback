/**
 * The semantic arm of document and web search scores a shortlist of the
 * nearest passages taken from the hnsw index, not every passage.
 *
 * Three things are pinned on a real database:
 * - the shortlist query can be answered from each kind's own hnsw index
 *   (EXPLAIN with sequential scans disabled names the index; an expression
 *   the index cannot serve, like PR 1's COALESCE, falls back to a scan);
 * - a crowd of nearer passages of the other kind, or dead entries, never
 *   take the shortlist's places (each kind walks its own index, and the scan
 *   is iterative), while a disabled page's passages make it fall back;
 * - with a full shortlist only its passages (and keyword hits) are scored.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))
const mockGenerateEmbedding = vi.fn()
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: (...args: unknown[]) => mockGenerateEmbedding(...args),
}))

import {
  assistantDocuments,
  assistantKnowledgeChunks,
  assistantWebSources,
  eq,
  inArray,
  sql,
} from '@/lib/server/db'
import type { AssistantDocumentId, AssistantWebSourceId } from '@quackback/ids'
import { documentShortlistQuery, rankDocumentPassages } from '../documents-retrieval'
import { rankWebPassages, webShortlistQuery } from '../web-sources-retrieval'
import { fetchShortlist, withVectorScan } from '../vector-search'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantKnowledgeChunks.id }).from(assistantKnowledgeChunks).limit(0)
  },
})

/**
 * The query points along one dimension; `off` tilts a vector away from it.
 * Dimensions no other suite's fake embeddings use, so passages written by a
 * suite running alongside (uncommitted, but still in the index) are far
 * from this query and cannot crowd its shortlist, nor these crowd theirs.
 */
function vector(off: number, jitter = 0): number[] {
  const v = new Array<number>(1536).fill(0)
  v[1000] = 1
  v[1001] = off
  // pgvector stores identical vectors as one index element; a crowd must
  // be distinct vectors to take distinct places in a scan.
  v[1002] = jitter
  return v
}
const literal = (v: number[]) => `[${v.join(',')}]`
const QUERY = vector(0)

async function document(title: string, off: number, jitter = 0): Promise<AssistantDocumentId> {
  const [row] = await testDb
    .insert(assistantDocuments)
    .values({ title, fileName: `${title}.pdf`, mimeType: 'application/pdf', content: title })
    .returning({ id: assistantDocuments.id })
  await testDb.insert(assistantKnowledgeChunks).values({
    documentId: row.id,
    ordinal: 0,
    content: `Passage of ${title}.`,
    embedding: sql`${literal(vector(off, jitter))}::vector` as unknown as number[],
  })
  return row.id
}

async function webPage(title: string, off: number, jitter = 0): Promise<AssistantWebSourceId> {
  const [row] = await testDb
    .insert(assistantWebSources)
    .values({
      url: `https://example.com/${encodeURIComponent(title)}`,
      title,
      content: title,
      fetchedAt: new Date(),
    })
    .returning({ id: assistantWebSources.id })
  await testDb.insert(assistantKnowledgeChunks).values({
    webSourceId: row.id,
    ordinal: 0,
    content: `Passage of ${title}.`,
    embedding: sql`${literal(vector(off, jitter))}::vector` as unknown as number[],
  })
  return row.id
}

/** Sequential scans and sorts priced out, so the planner takes the hnsw index. */
async function forceIndexScans(): Promise<void> {
  await testDb.execute(sql`SET LOCAL enable_seqscan = off`)
  await testDb.execute(sql`SET LOCAL enable_sort = off`)
}

/**
 * `count` embedded passages of one ready document or one enabled page, each
 * a distinct vector `off` from the query. Returns their ids.
 */
async function crowd(
  kind: 'document' | 'webpage',
  count: number,
  off: number
): Promise<Set<string>> {
  let parent: { documentId?: AssistantDocumentId; webSourceId?: AssistantWebSourceId }
  if (kind === 'document') {
    const [row] = await testDb
      .insert(assistantDocuments)
      .values({ title: 'Crowd', fileName: 'crowd.pdf', mimeType: 'application/pdf', content: 'x' })
      .returning({ id: assistantDocuments.id })
    parent = { documentId: row.id }
  } else {
    const [row] = await testDb
      .insert(assistantWebSources)
      .values({
        url: `https://example.com/crowd-${Math.random()}`,
        title: 'Crowd',
        content: 'x',
        fetchedAt: new Date(),
      })
      .returning({ id: assistantWebSources.id })
    parent = { webSourceId: row.id }
  }
  const rows = await testDb
    .insert(assistantKnowledgeChunks)
    .values(
      Array.from({ length: count }, (_, i) => ({
        ...parent,
        ordinal: i,
        content: `Crowd passage ${i}.`,
        embedding: sql`${literal(vector(off, (i + 1) / 10_000))}::vector` as unknown as number[],
      }))
    )
    .returning({ id: assistantKnowledgeChunks.id })
  return new Set(rows.map((r) => r.id))
}

/** The plan for a query, with sequential scans priced out so any usable index is taken. */
async function planOf(query: ReturnType<typeof sql>): Promise<string> {
  await testDb.execute(sql`SET LOCAL enable_seqscan = off`)
  await testDb.execute(sql`SET LOCAL enable_sort = off`)
  const rows = await testDb.execute<{ 'QUERY PLAN': string }>(sql`EXPLAIN ${query}`)
  return [...rows].map((r) => r['QUERY PLAN']).join('\n')
}

beforeEach(async () => {
  await fixture.begin()
  vi.clearAllMocks()
  mockGenerateEmbedding.mockResolvedValue(QUERY)
})
afterEach(fixture.rollback)
afterAll(fixture.close)

describe.skipIf(!fixture.available)('semantic shortlist over the hnsw index', () => {
  it('the document shortlist is answered from the document-passage hnsw index', async () => {
    await document('Router manual', 0.5)
    const plan = await planOf(documentShortlistQuery(literal(QUERY), 40))
    expect(plan).toContain('assistant_knowledge_chunks_document_embedding_hnsw_idx')
  })

  it('the web shortlist is answered from the web-passage hnsw index', async () => {
    await webPage('Router FAQ', 0.5)
    const plan = await planOf(webShortlistQuery(literal(QUERY), 40))
    expect(plan).toContain('assistant_knowledge_chunks_web_source_embedding_hnsw_idx')
  })

  it('control: ordering by an expression the index cannot serve does not use it', async () => {
    await document('Router manual', 0.5)
    const c = assistantKnowledgeChunks
    const plan = await planOf(
      sql`SELECT ${c.id} FROM ${c} WHERE ${c.embedding} IS NOT NULL AND ${c.documentId} IS NOT NULL
          ORDER BY COALESCE(${c.embedding}, NULL) <=> ${literal(QUERY)}::vector LIMIT 40`
    )
    expect(plan).not.toContain('hnsw_idx')
  })

  // These seed more usable passages of the searched kind than the shortlist
  // holds, so a working shortlist comes back full and restricts scoring; a
  // broken one (wrong index, other kind's rows, dead entries in its places)
  // comes back short or unusable and the assertion fails.

  it('a crowd of nearer web passages never takes the document shortlist', async () => {
    await forceIndexScans()
    await crowd('webpage', 200, 0.01)
    const docPassages = await crowd('document', 150, 0.3)

    const ids = await fetchShortlist(documentShortlistQuery(literal(QUERY), 100), 100)
    expect(ids).toHaveLength(100)
    expect(ids!.every((id) => docPassages.has(id))).toBe(true)
  })

  it('a crowd of nearer document passages never takes the web shortlist', async () => {
    await forceIndexScans()
    await crowd('document', 200, 0.01)
    const webPassages = await crowd('webpage', 150, 0.3)

    const ids = await fetchShortlist(webShortlistQuery(literal(QUERY), 100), 100)
    expect(ids).toHaveLength(100)
    expect(ids!.every((id) => webPassages.has(id))).toBe(true)
  })

  it('passages deleted but not yet vacuumed never take shortlist places', async () => {
    // Their index entries stay until vacuum; a plain hnsw scan returns its
    // nearest entries, all of them dead, and stops.
    await forceIndexScans()
    const dead = await crowd('document', 200, 0.01)
    await testDb
      .delete(assistantKnowledgeChunks)
      .where(inArray(assistantKnowledgeChunks.id, [...dead]))
    const live = await crowd('document', 150, 0.3)

    const ids = await fetchShortlist(documentShortlistQuery(literal(QUERY), 100), 100)
    expect(ids).toHaveLength(100)
    expect(ids!.every((id) => live.has(id))).toBe(true)
  })

  it('passages of a page that is switched off make the shortlist fall back', async () => {
    await forceIndexScans()
    const off = await crowd('webpage', 150, 0.01)
    await crowd('webpage', 150, 0.3)
    const [{ webSourceId }] = await testDb
      .select({ webSourceId: assistantKnowledgeChunks.webSourceId })
      .from(assistantKnowledgeChunks)
      .where(eq(assistantKnowledgeChunks.id, [...off][0]))
    await testDb
      .update(assistantWebSources)
      .set({ enabled: false })
      .where(eq(assistantWebSources.id, webSourceId!))

    expect(await fetchShortlist(webShortlistQuery(literal(QUERY), 100), 100)).toBeNull()
  })

  it('the scan is widened to the shortlist and iterative inside its transaction', async () => {
    const settings = await withVectorScan(100, async (tx) => {
      const rows = await tx.execute<{ ef: string; iterative: string }>(
        sql`SELECT current_setting('hnsw.ef_search', true) AS ef,
                   current_setting('hnsw.iterative_scan', true) AS iterative`
      )
      return [...rows][0]
    })
    expect(settings).toEqual({ ef: '100', iterative: 'relaxed_order' })
  })

  it('ranking with a shortlist scores only those passages; without one, every passage', async () => {
    const arms = { pattern: '%no keyword matches this%', vector: literal(QUERY), minScore: 0.35 }
    const near = await document('Near manual', 0.1)
    const far = await document('Far manual', 0.6)
    const [nearPassage] = await testDb
      .select({ id: assistantKnowledgeChunks.id })
      .from(assistantKnowledgeChunks)
      .where(eq(assistantKnowledgeChunks.documentId, near))

    const all = await rankDocumentPassages(arms, null)
    expect(new Set(all.map((d) => d.id))).toEqual(new Set([near, far]))
    const shortlisted = await rankDocumentPassages(arms, [nearPassage.id])
    expect(shortlisted.map((d) => d.id)).toEqual([near])

    const nearPage = await webPage('Near page', 0.1)
    const farPage = await webPage('Far page', 0.6)
    const [nearPagePassage] = await testDb
      .select({ id: assistantKnowledgeChunks.id })
      .from(assistantKnowledgeChunks)
      .where(eq(assistantKnowledgeChunks.webSourceId, nearPage))
    const terms = ['nothing']
    const allPages = await rankWebPassages(terms, literal(QUERY), 0.35, null)
    expect(new Set(allPages.map((p) => p.id))).toEqual(new Set([nearPage, farPage]))
    const shortPages = await rankWebPassages(terms, literal(QUERY), 0.35, [nearPagePassage.id])
    expect(shortPages.map((p) => p.id)).toEqual([nearPage])
  })

  it('keyword hits outside the shortlist are still found', async () => {
    const arms = { pattern: '%Zephyrine%', vector: literal(QUERY), minScore: 0.35 }
    const near = await document('Near manual', 0.1)
    const keyword = await document('Zephyrine handbook', 0.99)
    const [nearPassage] = await testDb
      .select({ id: assistantKnowledgeChunks.id })
      .from(assistantKnowledgeChunks)
      .where(eq(assistantKnowledgeChunks.documentId, near))

    const docs = await rankDocumentPassages(arms, [nearPassage.id])
    expect(docs.map((d) => d.id)).toContain(keyword)
  })
})
