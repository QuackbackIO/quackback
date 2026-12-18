/**
 * The startup backfills that split documents and web pages stored before
 * passages existed (`assistant_knowledge_chunks`) into passages.
 *
 * One walk per parent table. Each batch chunks the rows in its id range that
 * have no passages yet, in the batch transaction, and queues each row's
 * `assistant-knowledge-embed` job in that same transaction: the embedding is
 * a provider call, which never runs inside a batch. A row that already has
 * passages is skipped, so a second run changes nothing. Soft-deleted
 * documents are skipped too; retrieval never returns them.
 *
 * During a rolling deploy an older replica can still store a document or page
 * without passages after the walk has passed its id. So each walk registers a
 * follow-up, due about an hour later when the overlap has ended, that walks
 * the table again with the same step.
 *
 * Readers tolerate rows the walk has not reached: retrieval searches a parent
 * with no passages whole-row, as before (`documents-retrieval.ts`,
 * `web-sources-retrieval.ts`).
 */
import { sql, type SQLWrapper } from 'drizzle-orm'
import {
  assistantDocuments,
  assistantKnowledgeChunks,
  assistantWebSources,
  and,
  eq,
  type Transaction,
} from '@/lib/server/db'
import type { AssistantDocumentId, AssistantWebSourceId } from '@quackback/ids'
import type {
  BackfillDb,
  BackfillRange,
  BackfillWalk,
  BatchedBackfill,
} from '@/lib/server/backfills/batched'
import {
  enqueueKnowledgeEmbed,
  writeKnowledgeChunks,
  type KnowledgeParent,
} from './knowledge-chunks.service'

const REQUIRES = '0331_assistant_knowledge_chunks'

function inRange(column: SQLWrapper, { fromId, toId }: BackfillRange) {
  return sql`${column} <= ${toId}::uuid AND (${fromId}::uuid IS NULL OR ${column} > ${fromId}::uuid)`
}

async function chunkAll(
  tx: Transaction,
  rows: Array<{ parent: KnowledgeParent; content: string }>
) {
  for (const { parent, content } of rows) {
    await writeKnowledgeChunks(tx, parent, content)
    await enqueueKnowledgeEmbed(tx, parent)
  }
}

async function stepDocuments(tx: Transaction, range: BackfillRange): Promise<void> {
  const d = assistantDocuments
  const unchunked = sql`NOT EXISTS (
    SELECT 1 FROM ${assistantKnowledgeChunks} WHERE ${assistantKnowledgeChunks.documentId} = ${d.id}
  )`
  // A processing document is chunked by its ingest job, not here.
  const eligible = sql`${d.deletedAt} IS NULL AND ${d.status} = 'ready' AND ${unchunked}`
  // Lock the rows first: Replace file and the ingest job take the same row
  // lock, so once it is held nothing can change a document's file or write
  // its passages underneath this step.
  const candidates = await tx
    .select({ id: d.id })
    .from(d)
    .where(sql`${inRange(d.id, range)} AND ${eligible}`)
    .orderBy(d.id)
    .for('update')
  for (const { id } of candidates) {
    // Read again under the lock (a new statement sees what committed while
    // this step waited): a document replaced meanwhile is processing, or
    // already has its new file's passages, and is left alone. One whose
    // replacement is still waiting serves its current text, which is chunked
    // here; the swap rewrites the passages under the same lock.
    const [row] = await tx
      .select({ content: d.content })
      .from(d)
      .where(and(eq(d.id, id), eligible))
    if (!row) continue
    await chunkAll(tx, [{ parent: { kind: 'document', id }, content: row.content }])
  }
}

async function stepWebSources(tx: Transaction, range: BackfillRange): Promise<void> {
  const w = assistantWebSources
  const rows = await tx
    .select({ id: w.id, content: w.content })
    .from(w)
    .where(
      sql`${inRange(w.id, range)} AND NOT EXISTS (
        SELECT 1 FROM ${assistantKnowledgeChunks} WHERE ${assistantKnowledgeChunks.webSourceId} = ${w.id}
      )`
    )
  await chunkAll(
    tx,
    rows.map((r) => ({ parent: { kind: 'webpage', id: r.id }, content: r.content }))
  )
}

/** Long enough to need several passages, with a fact well past the start. */
function longText(marker: string): string {
  const filler = Array.from(
    { length: 20 },
    (_, i) => `Paragraph ${i} of ${marker} covers setup details that run on for a while.`
  ).join(' ')
  return `${filler}\n\n${filler}\n\nThe ${marker} fact sits deep in the text.`
}

/**
 * True when the seeded parent's passages exist, cover the deep fact, and its
 * embed job is queued. The fixture's rows are committed to a shared database,
 * where retrieval suites would find them, so the check then removes them (the
 * passages go with the parent).
 */
async function chunkedAndQueued(
  db: BackfillDb,
  table: 'assistant_documents' | 'assistant_web_sources',
  id: string,
  marker: string,
  dedupeKey: string
): Promise<boolean> {
  const column = table === 'assistant_documents' ? 'document_id' : 'web_source_id'
  const [row] = (await db.execute(sql`
    SELECT
      (SELECT count(*)::int FROM assistant_knowledge_chunks WHERE ${sql.identifier(column)} = ${id}::uuid) AS n,
      (SELECT count(*)::int FROM assistant_knowledge_chunks
        WHERE ${sql.identifier(column)} = ${id}::uuid AND content LIKE ${`%The ${marker} fact%`}) AS fact,
      (SELECT count(*)::int FROM job_queue
        WHERE queue = 'assistant-knowledge-embed' AND dedupe_key = ${dedupeKey}) AS jobs
  `)) as unknown as Array<{ n: number; fact: number; jobs: number }>
  await db.execute(
    sql`DELETE FROM job_queue WHERE queue = 'assistant-knowledge-embed' AND dedupe_key = ${dedupeKey}`
  )
  await db.execute(sql`DELETE FROM ${sql.identifier(table)} WHERE id = ${id}::uuid`)
  return row.n > 1 && row.fact > 0 && row.jobs === 1
}

const documentsWalk: BackfillWalk = {
  table: 'assistant_documents',
  // A document is up to 2,000,000 characters (about 1,500 passages).
  batchSize: 10,
  pauseMs: 50,
  step: stepDocuments,
  fixture: async (db) => {
    const marker = `doc-chunks-${crypto.randomUUID()}`
    const [row] = await db
      .insert(assistantDocuments)
      .values({
        title: marker,
        fileName: `${marker}.pdf`,
        mimeType: 'application/pdf',
        content: longText(marker),
      })
      .returning({ id: assistantDocuments.id })
    const uuid = row.id as AssistantDocumentId
    const raw = (await db.execute(
      sql`SELECT id::text AS id FROM assistant_documents WHERE title = ${marker}`
    )) as unknown as Array<{ id: string }>
    return (check) =>
      chunkedAndQueued(check, 'assistant_documents', raw[0].id, marker, `document:${uuid}`)
  },
}

const webSourcesWalk: BackfillWalk = {
  table: 'assistant_web_sources',
  batchSize: 50,
  pauseMs: 50,
  step: stepWebSources,
  fixture: async (db) => {
    const marker = `web-chunks-${crypto.randomUUID()}`
    const [row] = await db
      .insert(assistantWebSources)
      .values({
        url: `https://example.com/${marker}`,
        title: marker,
        content: longText(marker).replace(/\s+/g, ' '),
        // Disabled, so no retrieval suite sharing the database can match it.
        enabled: false,
        fetchedAt: new Date(),
      })
      .returning({ id: assistantWebSources.id })
    const uuid = row.id as AssistantWebSourceId
    const raw = (await db.execute(
      sql`SELECT id::text AS id FROM assistant_web_sources WHERE title = ${marker}`
    )) as unknown as Array<{ id: string }>
    return (check) =>
      chunkedAndQueued(check, 'assistant_web_sources', raw[0].id, marker, `webpage:${uuid}`)
  },
}

/** The follow-up of a walk: the same step again, after the rolling-deploy overlap. */
function withFollowUp(name: string, walk: BackfillWalk): BatchedBackfill {
  return {
    name,
    requiresMigration: REQUIRES,
    ...walk,
    followUp: { queue: 'ticket-frt-reconcile', delayMs: 60 * 60_000, ...walk },
  }
}

export const assistantDocumentChunksBackfill = withFollowUp(
  'assistant-document-chunks',
  documentsWalk
)

export const assistantWebSourceChunksBackfill = withFollowUp(
  'assistant-web-source-chunks',
  webSourcesWalk
)
