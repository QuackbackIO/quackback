/**
 * Knowledge chunks: the passages Quackback AI retrieves from uploaded documents and
 * crawled web pages. Each parent row is split into ordered passages of about
 * 1,500 characters (`assistant/knowledge-chunker.ts` in the web app), each
 * with its nearest heading and its own embedding, so retrieval returns the
 * passage that answers a question rather than the start of the file.
 *
 * Exactly one parent is set per row. Deleting the parent deletes its chunks;
 * a soft-deleted document keeps them, and retrieval filters on the parent.
 */
import {
  pgTable,
  uuid,
  text,
  integer,
  timestamp,
  index,
  uniqueIndex,
  check,
  customType,
  foreignKey,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { typeIdColumnNullable } from '@quackback/ids/drizzle'
import { assistantDocuments } from './assistant'
import { assistantWebSources } from './assistant-web-sources'

/** pgvector column, 1536 dims. Local to this file, per the schema convention. */
const vector = customType<{ data: number[] }>({
  dataType() {
    return 'vector(1536)'
  },
})

export const assistantKnowledgeChunks = pgTable(
  'assistant_knowledge_chunks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    documentId: typeIdColumnNullable('assistant_document')('document_id'),
    webSourceId: typeIdColumnNullable('assistant_web_source')('web_source_id'),
    /** Position of the passage within its parent, from 0. */
    ordinal: integer('ordinal').notNull(),
    /** The nearest heading above the passage, when the text has one. */
    heading: text('heading'),
    content: text('content').notNull(),
    embedding: vector('embedding'),
    embeddingModel: text('embedding_model'),
    embeddingUpdatedAt: timestamp('embedding_updated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Named here: the generated name for the web source key passes Postgres's
    // 63-character limit.
    foreignKey({
      name: 'assistant_knowledge_chunks_document_fk',
      columns: [table.documentId],
      foreignColumns: [assistantDocuments.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'assistant_knowledge_chunks_web_source_fk',
      columns: [table.webSourceId],
      foreignColumns: [assistantWebSources.id],
    }).onDelete('cascade'),
    uniqueIndex('assistant_knowledge_chunks_document_ordinal_uidx')
      .on(table.documentId, table.ordinal)
      .where(sql`${table.documentId} IS NOT NULL`),
    uniqueIndex('assistant_knowledge_chunks_web_source_ordinal_uidx')
      .on(table.webSourceId, table.ordinal)
      .where(sql`${table.webSourceId} IS NOT NULL`),
    // One nearest-neighbour index per parent kind: a document search walks
    // only document passages, a web search only web passages.
    index('assistant_knowledge_chunks_document_embedding_hnsw_idx')
      .using('hnsw', sql`${table.embedding} vector_cosine_ops`)
      .where(sql`${table.embedding} IS NOT NULL AND ${table.documentId} IS NOT NULL`),
    index('assistant_knowledge_chunks_web_source_embedding_hnsw_idx')
      .using('hnsw', sql`${table.embedding} vector_cosine_ops`)
      .where(sql`${table.embedding} IS NOT NULL AND ${table.webSourceId} IS NOT NULL`),
    // Word search over every passage (assistant/keyword-search.ts). Built in
    // the background after boot (DEFERRED_INDEX_SPECS), not in a migration.
    index('assistant_knowledge_chunks_content_fts_idx').using(
      'gin',
      sql`to_tsvector('simple', ${table.content})`
    ),
    check(
      'assistant_knowledge_chunks_one_parent_check',
      sql`num_nonnulls(${table.documentId}, ${table.webSourceId}) = 1`
    ),
  ]
)

export type AssistantKnowledgeChunk = typeof assistantKnowledgeChunks.$inferSelect
