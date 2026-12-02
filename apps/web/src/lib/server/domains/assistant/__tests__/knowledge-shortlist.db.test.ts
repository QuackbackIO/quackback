/**
 * The semantic arm of document and web search scores a shortlist of the
 * nearest passages taken from the hnsw index, not every passage.
 *
 * Three things are pinned on a real database:
 * - the shortlist query can be answered from each kind's own hnsw index
 *   (EXPLAIN with sequential scans disabled names the index; an expression
 *   the index cannot serve, like PR 1's COALESCE, falls back to a scan);
 * - a crowd of nearer passages of the other kind never starves the shortlist
 *   (each kind walks its own index);
 * - only the shortlist is scored: a passage outside it is not returned.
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
  sql,
} from '@/lib/server/db'
import type { AssistantDocumentId, AssistantWebSourceId } from '@quackback/ids'
import { documentSemanticShortlist, retrieveAssistantDocuments } from '../documents-retrieval'
import { retrieveWebSources, webSemanticShortlist } from '../web-sources-retrieval'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantKnowledgeChunks.id }).from(assistantKnowledgeChunks).limit(0)
  },
})

/** The query points along dimension 0; `off` tilts a vector away from it. */
function vector(off: number): number[] {
  const v = new Array<number>(1536).fill(0)
  v[0] = 1
  v[1] = off
  return v
}
const literal = (v: number[]) => `[${v.join(',')}]`
const QUERY = vector(0)

async function document(title: string, off: number): Promise<AssistantDocumentId> {
  const [row] = await testDb
    .insert(assistantDocuments)
    .values({ title, fileName: `${title}.pdf`, mimeType: 'application/pdf', content: title })
    .returning({ id: assistantDocuments.id })
  await testDb.insert(assistantKnowledgeChunks).values({
    documentId: row.id,
    ordinal: 0,
    content: `Passage of ${title}.`,
    embedding: sql`${literal(vector(off))}::vector` as unknown as number[],
  })
  return row.id
}

async function webPage(title: string, off: number): Promise<AssistantWebSourceId> {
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
    embedding: sql`${literal(vector(off))}::vector` as unknown as number[],
  })
  return row.id
}

/** The plan for a query, with sequential scans priced out so any usable index is taken. */
async function planOf(query: ReturnType<typeof sql>): Promise<string> {
  await testDb.execute(sql`SET LOCAL enable_seqscan = off`)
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
    const plan = await planOf(
      sql`SELECT * FROM ${documentSemanticShortlist(literal(QUERY), 40)} AS shortlist(id)`
    )
    expect(plan).toContain('assistant_knowledge_chunks_document_embedding_hnsw_idx')
  })

  it('the web shortlist is answered from the web-passage hnsw index', async () => {
    await webPage('Router FAQ', 0.5)
    const plan = await planOf(
      sql`SELECT * FROM ${webSemanticShortlist(literal(QUERY), 40)} AS shortlist(id)`
    )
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

  it('a crowd of nearer web passages never starves the document shortlist', async () => {
    await testDb.execute(sql`SET LOCAL enable_seqscan = off`)
    for (let i = 0; i < 60; i++) await webPage(`Web page ${i}`, 0.01)
    const doc = await document('Device manual', 0.6)

    const docs = await retrieveAssistantDocuments('no keyword matches this', 'public')
    expect(docs.map((d) => d.id)).toEqual([doc])
  })

  it('a crowd of nearer document passages never starves the web shortlist', async () => {
    await testDb.execute(sql`SET LOCAL enable_seqscan = off`)
    for (let i = 0; i < 60; i++) await document(`Document ${i}`, 0.01)
    const page = await webPage('Status page', 0.6)

    const pages = await retrieveWebSources('no keyword matches this')
    expect(pages.map((p) => p.id)).toEqual([page])
  })

  it('only the shortlist is scored: a semantic match outside it is not returned', async () => {
    const near = await document('Near manual', 0.1)
    const far = await document('Far manual', 0.6)

    const all = await retrieveAssistantDocuments('no keyword matches this', 'public')
    expect(new Set(all.map((d) => d.id))).toEqual(new Set([near, far]))

    const shortlisted = await retrieveAssistantDocuments('no keyword matches this', 'public', {
      shortlist: 1,
    })
    expect(shortlisted.map((d) => d.id)).toEqual([near])

    const nearPage = await webPage('Near page', 0.1)
    await webPage('Far page', 0.6)
    const pages = await retrieveWebSources('no keyword matches this', { shortlist: 1 })
    expect(pages.map((p) => p.id)).toEqual([nearPage])
  })

  it('keyword hits outside the shortlist are still found', async () => {
    await document('Near manual', 0.1)
    const keyword = await document('Zephyrine handbook', 0.99)

    const docs = await retrieveAssistantDocuments('Zephyrine', 'public', { shortlist: 1 })
    expect(docs.map((d) => d.id)).toContain(keyword)
  })
})
