/**
 * The startup backfills that chunk documents and web pages stored before
 * passages existed.
 *
 * Real Postgres and real commits, like the shared backfill suite: the walk
 * runs its own short transactions. Each backfill runs under a name of its own
 * with small batches, so this suite shares no lock, cursor or marker with the
 * registered ones, and every row it seeds carries a unique marker.
 */
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { closeHarness } from '@/lib/server/jobs/__tests__/harness'

vi.mock('@/lib/server/db', async (importOriginal) => {
  const { testDb } = await import('@/lib/server/jobs/__tests__/harness')
  return {
    ...(await importOriginal<typeof import('@/lib/server/db')>()),
    db: new Proxy(
      {},
      {
        get(_t, prop) {
          const handle = testDb()
          const value = Reflect.get(handle as object, prop, handle)
          return typeof value === 'function' ? value.bind(handle) : value
        },
      }
    ),
  }
})
vi.mock('@/lib/server/domains/embeddings/embedding.service', () => ({
  generateEmbedding: vi.fn().mockResolvedValue(null),
}))

import {
  assistantDocuments,
  assistantKnowledgeChunks,
  assistantWebSources,
  eq,
  like,
} from '@/lib/server/db'
import {
  __setBackfillsForTests,
  walkBackfill,
  type BatchedBackfill,
} from '@/lib/server/backfills/batched'
import {
  cleanupBackfill,
  testDb,
  testSql,
  uniqueName,
} from '@/lib/server/backfills/__tests__/harness'
import {
  assistantDocumentChunksBackfill,
  assistantWebSourceChunksBackfill,
} from '../knowledge-chunks.backfill'
import { writeKnowledgeChunks } from '../knowledge-chunks.service'
import { documentsKnowledgeSource } from '../documents-retrieval'

const names: string[] = []
const markers: string[] = []

afterEach(() => __setBackfillsForTests(null))
afterAll(async () => {
  for (const name of names) await cleanupBackfill(name)
  for (const m of markers) {
    // The embed jobs the walks queued, keyed by each parent's TypeID.
    const docs = await testDb()
      .select({ id: assistantDocuments.id })
      .from(assistantDocuments)
      .where(like(assistantDocuments.title, `${m}%`))
    const pages = await testDb()
      .select({ id: assistantWebSources.id })
      .from(assistantWebSources)
      .where(like(assistantWebSources.title, `${m}%`))
    const keys = [...docs.map((d) => `document:${d.id}`), ...pages.map((p) => `webpage:${p.id}`)]
    await testSql()`DELETE FROM job_queue WHERE queue = 'assistant-knowledge-embed' AND dedupe_key = ANY(${keys}::text[])`
    await testSql()`DELETE FROM assistant_documents WHERE title LIKE ${`${m}%`}`
    await testSql()`DELETE FROM assistant_web_sources WHERE title LIKE ${`${m}%`}`
  }
  await closeHarness()
})

/** A copy of a registered backfill under its own name, two rows a batch. */
function named(base: BatchedBackfill, label: string): BatchedBackfill {
  const name = uniqueName(label)
  names.push(name)
  const entry = { ...base, name, batchSize: 2, pauseMs: 0 }
  __setBackfillsForTests([entry])
  return entry
}

function marker(label: string): string {
  const m = `kc-${label}-${crypto.randomUUID()}`
  markers.push(m)
  return m
}

const DEEP_FACT = 'The obsidianite valve must be closed before draining the tank.'

/** About 9,000 characters with the fact near the end, as a pre-passages upload. */
function longManual(m: string): string {
  const para = (i: number) =>
    Array.from({ length: 8 }, (_, j) => `${m} part ${i} line ${j} lists spare parts.`).join(' ')
  return [...Array.from({ length: 20 }, (_, i) => para(i)), DEEP_FACT].join('\n\n')
}

async function chunkCount(column: 'document_id' | 'web_source_id', ids: string[]) {
  const rows = await testSql()<{ id: string; n: number }[]>`
    SELECT p.id::text AS id, count(c.id)::int AS n
    FROM unnest(${ids}::uuid[]) AS p(id)
    LEFT JOIN assistant_knowledge_chunks c ON c.${testSql()(column)} = p.id
    GROUP BY p.id
  `
  return Object.fromEntries(rows.map((r) => [r.id, r.n]))
}

async function rawIds(table: 'assistant_documents' | 'assistant_web_sources', m: string) {
  const rows = await testSql()<{ id: string; title: string }[]>`
    SELECT id::text AS id, title FROM ${testSql()(table)} WHERE title LIKE ${`${m}%`} ORDER BY title
  `
  return Object.fromEntries(rows.map((r) => [r.title.slice(m.length + 1), r.id]))
}

describe('assistant document chunks backfill', () => {
  it('chunks every live unchunked document, leaves chunked and deleted ones, and queues embedding', async () => {
    const m = marker('doc')
    const seeded = await testDb()
      .insert(assistantDocuments)
      .values(
        ['a', 'b', 'c', 'chunked', 'deleted'].map((label) => ({
          title: `${m}-${label}`,
          fileName: `${label}.pdf`,
          mimeType: 'application/pdf',
          content: longManual(m),
          deletedAt: label === 'deleted' ? new Date() : null,
        }))
      )
      .returning({ id: assistantDocuments.id, title: assistantDocuments.title })
    const chunkedId = seeded.find((r) => r.title.endsWith('-chunked'))!.id
    await writeKnowledgeChunks(testDb(), { kind: 'document', id: chunkedId }, 'Already chunked.')
    const ids = await rawIds('assistant_documents', m)

    await walkBackfill(named(assistantDocumentChunksBackfill, 'doc-chunks'))

    const counts = await chunkCount('document_id', Object.values(ids))
    for (const label of ['a', 'b', 'c']) expect(counts[ids[label]]).toBeGreaterThan(4)
    // A document chunked at ingest keeps its passages as they were.
    expect(counts[ids.chunked]).toBe(1)
    expect(counts[ids.deleted]).toBe(0)

    const jobs = await testSql()<{ dedupe_key: string }[]>`
      SELECT dedupe_key FROM job_queue WHERE queue = 'assistant-knowledge-embed'
        AND dedupe_key = ANY(${seeded.map((r) => `document:${r.id}`)}::text[])
    `
    expect(jobs.map((j) => j.dedupe_key).sort()).toEqual(
      seeded
        .filter((r) => /-(a|b|c)$/.test(r.title))
        .map((r) => `document:${r.id}`)
        .sort()
    )
  })

  it('makes a deep passage of an old document retrievable as its excerpt', async () => {
    const m = marker('deep')
    await testDb()
      .insert(assistantDocuments)
      .values({
        title: `${m}-manual`,
        fileName: 'manual.pdf',
        mimeType: 'application/pdf',
        content: longManual(m),
      })
    const before = await documentsKnowledgeSource.retrieve('obsidianite valve', 'public', {
      topK: 50,
    })
    const mine = (items: typeof before) => items.find((i) => i.title === `${m}-manual`)
    // Unchunked, it is still found, whole-row: the start of the file.
    expect(mine(before)).toBeDefined()
    expect(mine(before)!.excerpt).not.toContain(DEEP_FACT)

    await walkBackfill(named(assistantDocumentChunksBackfill, 'doc-deep'))

    const after = await documentsKnowledgeSource.retrieve('obsidianite valve', 'public', {
      topK: 50,
    })
    expect(mine(after)?.excerpt).toContain(DEEP_FACT)
  })

  it('a second run changes nothing', async () => {
    const m = marker('again')
    const [doc] = await testDb()
      .insert(assistantDocuments)
      .values({
        title: `${m}-x`,
        fileName: 'x.pdf',
        mimeType: 'application/pdf',
        content: longManual(m),
      })
      .returning({ id: assistantDocuments.id })
    const passages = () =>
      testDb()
        .select({ id: assistantKnowledgeChunks.id })
        .from(assistantKnowledgeChunks)
        .where(eq(assistantKnowledgeChunks.documentId, doc.id))
    await walkBackfill(named(assistantDocumentChunksBackfill, 'doc-again-1'))
    const first = await passages()
    expect(first.length).toBeGreaterThan(4)

    await walkBackfill(named(assistantDocumentChunksBackfill, 'doc-again-2'))

    expect((await passages()).map((r) => r.id).sort()).toEqual(first.map((r) => r.id).sort())
  })

  it('never writes an old file over a Replace file that lands while it runs', async () => {
    const m = marker('replace')
    const [doc] = await testDb()
      .insert(assistantDocuments)
      .values({
        title: `${m}-x`,
        fileName: 'old.pdf',
        mimeType: 'application/pdf',
        content: longManual(m),
      })
      .returning({ id: assistantDocuments.id })

    const { x: rawId } = await rawIds('assistant_documents', m)
    // Another connection replaces the file and writes the new file's one
    // passage, holding the row lock the way Replace and the ingest job do,
    // while the walk starts.
    let walk: Promise<unknown> | undefined
    await testSql().begin(async (other) => {
      await other`SELECT id FROM assistant_documents WHERE id = ${rawId}::uuid FOR UPDATE`
      await other`UPDATE assistant_documents SET content = 'New file.', file_version = 2 WHERE id = ${rawId}::uuid`
      await other`INSERT INTO assistant_knowledge_chunks (document_id, ordinal, content) VALUES (${rawId}::uuid, 0, 'New file.')`
      walk = walkBackfill(named(assistantDocumentChunksBackfill, 'doc-replace'))
      await new Promise((resolve) => setTimeout(resolve, 300))
    })
    await walk

    const passages = await testDb()
      .select({ content: assistantKnowledgeChunks.content })
      .from(assistantKnowledgeChunks)
      .where(eq(assistantKnowledgeChunks.documentId, doc.id))
    expect(passages).toEqual([{ content: 'New file.' }])
  })
})

describe('assistant web source chunks backfill', () => {
  it('chunks every unchunked page, disabled or not, and queues embedding', async () => {
    const m = marker('web')
    const seeded = await testDb()
      .insert(assistantWebSources)
      .values(
        ['a', 'b', 'c'].map((label) => ({
          url: `https://example.com/${m}/${label}`,
          title: `${m}-${label}`,
          content: longManual(m).replace(/\s+/g, ' '),
          // Disabled, as the walk ignores it: a retrieval suite running
          // alongside on the shared database never matches these rows.
          enabled: false,
          fetchedAt: new Date(),
        }))
      )
      .returning({ id: assistantWebSources.id })
    const ids = await rawIds('assistant_web_sources', m)

    await walkBackfill(named(assistantWebSourceChunksBackfill, 'web-chunks'))

    const counts = await chunkCount('web_source_id', Object.values(ids))
    for (const label of ['a', 'b', 'c']) expect(counts[ids[label]]).toBeGreaterThan(4)
    const jobs = await testSql()<{ n: number }[]>`
      SELECT count(*)::int AS n FROM job_queue WHERE queue = 'assistant-knowledge-embed'
        AND dedupe_key = ANY(${seeded.map((r) => `webpage:${r.id}`)}::text[])
    `
    expect(jobs[0].n).toBe(3)
  })
})
