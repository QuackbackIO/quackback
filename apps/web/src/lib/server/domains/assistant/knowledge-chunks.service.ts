/**
 * Writing and embedding the passages (`assistant_knowledge_chunks`) Quackback AI
 * retrieves from uploaded documents and crawled web pages.
 *
 * Ingest writes a parent's chunks in the same transaction as the parent row,
 * so a parent is never seen with half its passages (retrieval reads "no
 * chunks" as "not chunked yet" and falls back to the whole row). Embedding is
 * a provider call per passage, so it never runs inside that transaction: the
 * transaction enqueues an `assistant-knowledge-embed` job for the parent, and
 * the job embeds every passage still missing one. Embedding is best-effort, as
 * for every other grounding source: a passage with no embedding is still found
 * by the keyword arm, and for a document the semantic arm falls back to the
 * whole document's embedding.
 */
import {
  db,
  assistantDocuments,
  assistantKnowledgeChunks,
  assistantWebSources,
  and,
  asc,
  eq,
  isNull,
  sql,
  type Database,
  type Transaction,
} from '@/lib/server/db'
import { isValidTypeId, type AssistantDocumentId, type AssistantWebSourceId } from '@quackback/ids'
import { generateEmbedding } from '@/lib/server/domains/embeddings/embedding.service'
import { getEmbeddingModel } from '@/lib/server/domains/ai/models'
import { getOpenAI } from '@/lib/server/domains/ai/config'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import type { JobHandler } from '@/lib/server/jobs/definitions'
import { logger } from '@/lib/server/logger'
import { chunkKnowledgeText } from './knowledge-chunker'

const log = logger.child({ component: 'assistant-knowledge-chunks' })

/** The queue that embeds a parent's passages after they are written. */
export const KNOWLEDGE_EMBED_QUEUE = 'assistant-knowledge-embed'
export const KNOWLEDGE_EMBED_MAX_ATTEMPTS = 3

/** Passages embedded at once; bounds provider concurrency for a long manual. */
const EMBED_CONCURRENCY = 4
/** Consecutive failed embedding calls after which a run stops. */
const STOP_AFTER_FAILURES = 8
/** Rows per insert statement, well under the bind-parameter limit. */
const INSERT_BATCH = 500

export type KnowledgeParent =
  { kind: 'document'; id: AssistantDocumentId } | { kind: 'webpage'; id: AssistantWebSourceId }

type Executor = Database | Transaction

function parentColumn(parent: KnowledgeParent) {
  return parent.kind === 'document'
    ? eq(assistantKnowledgeChunks.documentId, parent.id)
    : eq(assistantKnowledgeChunks.webSourceId, parent.id)
}

/**
 * Replace a parent's passages with the chunks of `text`. Run it in the
 * transaction that writes the parent, and pass that transaction. Returns how
 * many passages were written.
 */
export async function writeKnowledgeChunks(
  executor: Executor,
  parent: KnowledgeParent,
  text: string
): Promise<number> {
  const chunks = chunkKnowledgeText(text)
  await executor.delete(assistantKnowledgeChunks).where(parentColumn(parent))
  for (let i = 0; i < chunks.length; i += INSERT_BATCH) {
    await executor
      .insert(assistantKnowledgeChunks)
      .values(
        chunks.slice(i, i + INSERT_BATCH).map((chunk) => ({
          documentId: parent.kind === 'document' ? parent.id : null,
          webSourceId: parent.kind === 'webpage' ? parent.id : null,
          ordinal: chunk.ordinal,
          heading: chunk.heading,
          content: chunk.content,
        }))
      )
      // Chunking is deterministic, so a concurrent writer of the same parent
      // (an older replica's backfill walk) wrote the same rows: keep theirs.
      .onConflictDoNothing()
  }
  return chunks.length
}

/**
 * Queue the embedding of a parent's passages. Pass the transaction that wrote
 * them, so the job exists exactly when the passages do. A dedupe key is
 * spent for good once used, so a parent whose passages are rewritten (a
 * replaced file) passes a `revision` that names this set of passages.
 */
export async function enqueueKnowledgeEmbed(
  executor: Executor,
  parent: KnowledgeParent,
  revision?: string
): Promise<void> {
  await enqueueJob({
    queue: KNOWLEDGE_EMBED_QUEUE,
    dedupeKey: `${parent.kind}:${parent.id}${revision ? `:${revision}` : ''}`,
    payload: parent.kind === 'document' ? { documentId: parent.id } : { webSourceId: parent.id },
    maxAttempts: KNOWLEDGE_EMBED_MAX_ATTEMPTS,
    executor,
  })
}

/** The parent's title, or null when it is gone (deleted, or a soft-deleted or unready document). */
async function parentTitle(parent: KnowledgeParent): Promise<string | null> {
  if (parent.kind === 'document') {
    const [row] = await db
      .select({ title: assistantDocuments.title })
      .from(assistantDocuments)
      .where(
        and(
          eq(assistantDocuments.id, parent.id),
          isNull(assistantDocuments.deletedAt),
          eq(assistantDocuments.status, 'ready')
        )
      )
    return row?.title ?? null
  }
  const [row] = await db
    .select({ title: assistantWebSources.title })
    .from(assistantWebSources)
    .where(eq(assistantWebSources.id, parent.id))
  return row?.title ?? null
}

/**
 * Embed every passage of a parent that has no embedding yet. Best-effort: a
 * passage whose call fails keeps no embedding and is logged; the keyword arm
 * still finds it. Uses the shared `db`, so never call it inside a transaction.
 */
export async function embedKnowledgeChunks(
  parent: KnowledgeParent
): Promise<{ embedded: number; missing: number }> {
  const title = await parentTitle(parent)
  if (title === null) return { embedded: 0, missing: 0 }

  const pending = await db
    .select({
      id: assistantKnowledgeChunks.id,
      heading: assistantKnowledgeChunks.heading,
      content: assistantKnowledgeChunks.content,
    })
    .from(assistantKnowledgeChunks)
    .where(and(parentColumn(parent), isNull(assistantKnowledgeChunks.embedding)))
    .orderBy(asc(assistantKnowledgeChunks.ordinal))

  return embedPassages(title, pending, async (id, values) => {
    await db.update(assistantKnowledgeChunks).set(values).where(eq(assistantKnowledgeChunks.id, id))
  })
}

export async function embedPassages(
  title: string,
  pending: Array<{ id: string; heading: string | null; content: string }>,
  save: (
    id: string,
    values: {
      embedding: ReturnType<typeof sql<number[]>>
      embeddingModel: string
      embeddingUpdatedAt: Date
    }
  ) => Promise<void>
) {
  let embedded = 0
  let next = 0
  let failedInARow = 0
  const model = getEmbeddingModel() ?? 'unknown'
  const worker = async () => {
    // A provider that is down fails every call; stop early rather than spend
    // one failing call per passage of a long manual. The job retries later.
    while (next < pending.length && failedInARow < STOP_AFTER_FAILURES) {
      const chunk = pending[next++]
      const input = [title, chunk.heading, chunk.content].filter(Boolean).join('\n\n')
      try {
        const embedding = await generateEmbedding(input, {
          pipelineStep: 'assistant_knowledge_chunk_embedding',
        })
        if (!embedding) {
          failedInARow += 1
          continue
        }
        await save(chunk.id, {
          embedding: sql<number[]>`${`[${embedding.join(',')}]`}::vector`,
          embeddingModel: model,
          embeddingUpdatedAt: new Date(),
        })
        embedded += 1
        failedInARow = 0
      } catch (err) {
        failedInARow += 1
        log.error({ err, passageId: chunk.id }, 'assistant knowledge chunk embedding failed')
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(EMBED_CONCURRENCY, pending.length) }, worker))

  const missing = pending.length - embedded
  log.info({ embedded, missing }, 'assistant knowledge chunks embedded')
  return { embedded, missing }
}

/**
 * The `assistant-knowledge-embed` job: embed one parent's passages. With
 * embeddings configured, a run that leaves passages unembedded (a provider
 * outage) throws, so the queue retries it with backoff; with them
 * unconfigured there is nothing to retry, and the passages stay keyword-only.
 */
export const runKnowledgeEmbedJob: JobHandler = async (job) => {
  const { documentId, webSourceId } = job.payload as {
    documentId?: unknown
    webSourceId?: unknown
  }
  let parent: KnowledgeParent
  if (typeof documentId === 'string' && isValidTypeId(documentId, 'assistant_document')) {
    parent = { kind: 'document', id: documentId as AssistantDocumentId }
  } else if (
    typeof webSourceId === 'string' &&
    isValidTypeId(webSourceId, 'assistant_web_source')
  ) {
    parent = { kind: 'webpage', id: webSourceId as AssistantWebSourceId }
  } else {
    log.warn({ payload: job.payload }, 'assistant knowledge embed job has no valid parent')
    return
  }
  const { missing } = await embedKnowledgeChunks(parent)
  if (missing > 0 && getOpenAI() && getEmbeddingModel()) {
    throw new Error(`${missing} passage(s) of ${parent.kind} ${parent.id} are still unembedded`)
  }
}
