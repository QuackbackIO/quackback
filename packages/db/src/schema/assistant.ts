import {
  pgTable,
  text,
  timestamp,
  jsonb,
  integer,
  boolean,
  index,
  check,
  customType,
  primaryKey,
  foreignKey,
  uniqueIndex,
} from 'drizzle-orm/pg-core'
import { relations, sql } from 'drizzle-orm'
import { typeIdWithDefault, typeIdColumn, typeIdColumnNullable } from '@quackback/ids/drizzle'
import { conversations } from './conversation'
import { principal } from './auth'

/**
 * Assistant involvement record — the audit/KPI unit for the in-product AI
 * agent (Quackback AI). One row per conversation the assistant engages, carrying how
 * it was triggered, its terminal status, the structured hand-off reason (if
 * any), the sources it cited, and a CSAT rating once the assistant was the last
 * handler. Turn-level detail (tool calls, tokens) lives on message metadata and
 * `ai_usage_log`; this table is the reporting spine.
 */

/** How the assistant came to engage a conversation. */
export const ASSISTANT_INVOLVEMENT_TRIGGERS = ['first_touch', 'workflow', 'agent_handback'] as const

/**
 * Terminal lifecycle of one involvement. `resolved_confirmed` = explicit
 * customer affirmation; `resolved_assumed` = customer inactivity after a real
 * answer. At most one resolution per conversation.
 */
export const ASSISTANT_INVOLVEMENT_STATUSES = [
  'active',
  'handed_off',
  'resolved_confirmed',
  'resolved_assumed',
  'abandoned',
] as const

/** Structured reasons the MODEL may hand off with (it decides THAT, never WHERE).
 *  This is the canonical model-pickable list; the handoff tool schema derives
 *  from it, so a reason added here reaches the model automatically. */
export const ASSISTANT_MODEL_HANDOFF_REASONS = [
  'explicit_request',
  'frustration',
  'repetition',
  'low_confidence',
  'capability_limit',
  'safety',
] as const

/** Full storage union: the model-pickable reasons plus the server-assigned
 *  ones, never offered to the model. `system_error` is the failure floor's
 *  reason when a turn dies before the model produced anything;
 *  `awaiting_confirmation` is set when a customer turn filed an action that a
 *  teammate has to confirm. */
export const ASSISTANT_HANDOFF_REASONS = [
  ...ASSISTANT_MODEL_HANDOFF_REASONS,
  'system_error',
  'awaiting_confirmation',
] as const

export type AssistantInvolvementTrigger = (typeof ASSISTANT_INVOLVEMENT_TRIGGERS)[number]
export type AssistantInvolvementStatus = (typeof ASSISTANT_INVOLVEMENT_STATUSES)[number]
export type AssistantHandoffReason = (typeof ASSISTANT_HANDOFF_REASONS)[number]

/** One cited source captured on an involvement (a help-center article, a feedback post, an admin-curated snippet, a past-conversation summary, a closed ticket, a changelog entry, an uploaded knowledge document, or an admin-added web page). `type` mirrors ASSISTANT_CITATION_TYPES (apps/web citation-types.ts). */
export interface AssistantInvolvementSource {
  type: 'article' | 'post' | 'snippet' | 'summary' | 'ticket' | 'changelog' | 'document' | 'webpage'
  id: string
  title?: string
  url?: string
}

export const assistantInvolvements = pgTable(
  'assistant_involvements',
  {
    id: typeIdWithDefault('assistant_involvement')('id').primaryKey(),
    conversationId: typeIdColumn('conversation')('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    triggeredBy: text('triggered_by', { enum: ASSISTANT_INVOLVEMENT_TRIGGERS }).notNull(),
    status: text('status', { enum: ASSISTANT_INVOLVEMENT_STATUSES }).notNull().default('active'),
    handoffReason: text('handoff_reason', { enum: ASSISTANT_HANDOFF_REASONS }),
    sources: jsonb('sources').$type<AssistantInvolvementSource[]>().notNull().default([]),
    rating: integer('rating'),
    // When Quackback AI made its single escalation offer. Its presence is the
    // "already offered" flag: the engine escalates straight to hand-off on a
    // repeat rather than offering a human twice.
    escalationOfferedAt: timestamp('escalation_offered_at', { withTimezone: true }),
    // When Quackback AI last gave a substantive answer. Drives the assumed-resolution
    // inactivity sweep — a quiet thread past the window is resolved as assumed.
    lastAssistantAnswerAt: timestamp('last_assistant_answer_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [
    index('assistant_involvements_conversation_id_idx').on(t.conversationId),
    // Drives the stale-involvement sweep, which scans active involvements by
    // last-answer time; partial so only active rows are indexed.
    index('assistant_involvements_active_answer_idx')
      .on(t.lastAssistantAnswerAt)
      .where(sql`${t.status} = 'active'`),
    // Drives the Quackback AI performance dashboard's date-range scan.
    index('assistant_involvements_created_at_idx').on(t.createdAt),
  ]
)

export const assistantInvolvementsRelations = relations(assistantInvolvements, ({ one }) => ({
  conversation: one(conversations, {
    fields: [assistantInvolvements.conversationId],
    references: [conversations.id],
  }),
}))

/** pgvector column, 1536 dims (OpenAI text-embedding-3-small). Local to this
 *  file, mirroring the per-schema-file `vector` customType convention (see
 *  posts.ts / kb.ts) rather than a shared export. */
const vector = customType<{ data: number[] }>({
  dataType() {
    return 'vector(1536)'
  },
})

/** Raw bytes. postgres.js reads and writes `bytea` as a Buffer. */
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea'
  },
})

/** Mirrors `ContentAudience` (apps/web assistant/audience.ts) — kept as its
 *  own literal array here rather than importing that app-layer type, so this
 *  package stays independent of the web app. */
export const ASSISTANT_SNIPPET_AUDIENCES = ['public', 'team', 'internal'] as const
export type AssistantSnippetAudience = (typeof ASSISTANT_SNIPPET_AUDIENCES)[number]

/**
 * Snippets — short, private facts an admin curates for Quackback AI to ground
 * answers on, alongside the knowledge base and (when enabled) feedback
 * posts. Unlike a guidance rule (which steers HOW Quackback AI answers), a snippet
 * IS an answerable fact: it is embedded on write and retrieved the same way
 * a KB article is (`assistant/snippets-retrieval.ts`), scoped by its own
 * `audience` ceiling rather than a surface allowlist. No vector index
 * (matches house style: exact scan until corpus size demands one).
 */
export const assistantSnippets = pgTable(
  'assistant_snippets',
  {
    id: typeIdWithDefault('assistant_snippet')('id').primaryKey(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    /**
     * Legacy visibility tier. Read only for a row whose availability flags
     * are still NULL (from before the flags, until the startup backfill
     * reaches it); every write sets the flags and a never-wider audience.
     */
    audience: text('audience', { enum: ASSISTANT_SNIPPET_AUDIENCES }).notNull().default('team'),
    /** Whether the customer-facing Agent may use it. NULL: derived from `audience`. */
    availableToAgent: boolean('available_to_agent'),
    /** Whether Copilot (and the other teammate surfaces) may use it. NULL: derived from `audience`. */
    availableToCopilot: boolean('available_to_copilot'),
    enabled: boolean('enabled').notNull().default(true),
    embedding: vector('embedding'),
    embeddingModel: text('embedding_model'),
    embeddingUpdatedAt: timestamp('embedding_updated_at', { withTimezone: true }),
    // Nulled on the author's deletion — the snippet outlives them.
    createdById: typeIdColumnNullable('principal')('created_by_id').references(() => principal.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index('assistant_snippets_enabled_audience_idx').on(table.enabled, table.audience),
    index('assistant_snippets_embedding_hnsw_idx')
      .using('hnsw', sql`${table.embedding} vector_cosine_ops`)
      .where(sql`${table.embedding} IS NOT NULL`),
    // Word search for the assistant (assistant/keyword-search.ts, 0336).
    index('assistant_snippets_fts_idx').using(
      'gin',
      sql`to_tsvector('simple', ${table.title} || ' ' || ${table.content})`
    ),
    check('assistant_snippets_title_length_check', sql`char_length(${table.title}) <= 120`),
    check('assistant_snippets_content_length_check', sql`char_length(${table.content}) <= 2000`),
    check(
      'assistant_snippets_audience_check',
      sql`${table.audience} IN ('public','team','internal')`
    ),
  ]
)

export type AssistantSnippet = typeof assistantSnippets.$inferSelect

export const assistantSnippetsRelations = relations(assistantSnippets, ({ one }) => ({
  createdBy: one(principal, {
    fields: [assistantSnippets.createdById],
    references: [principal.id],
  }),
}))

/** Lifecycle of an uploaded knowledge document. */
export const ASSISTANT_DOCUMENT_STATUSES = ['processing', 'ready', 'failed'] as const
export type AssistantDocumentStatus = (typeof ASSISTANT_DOCUMENT_STATUSES)[number]

/**
 * Why a document could not be read. Stored as a code so the settings page
 * can say it in the viewer's language.
 */
export const ASSISTANT_DOCUMENT_FAILURE_REASONS = [
  'no_text',
  'password_protected',
  'too_large',
  'unsupported_type',
  'unreadable',
  'upload_incomplete',
] as const
export type AssistantDocumentFailureReason = (typeof ASSISTANT_DOCUMENT_FAILURE_REASONS)[number]

/**
 * Knowledge documents — admin-uploaded files (today: PDFs) whose extracted
 * text grounds Quackback AI's answers, alongside the curated snippets above. Unlike
 * a snippet (a short typed fact), a document is an uploaded artifact: the
 * extracted full text lives in `content` and is embedded on ingest
 * (`assistant/document.service.ts`) for the same hybrid retrieval the
 * changelog source uses (`assistant/documents-retrieval.ts`).
 *
 * Each document says whether the Agent, Copilot or both may use it
 * (`available_to_*`); retrieval reads only the flag of the turn's assistant
 * (`assistant/knowledge-availability.ts`). `storageKey` keeps the original bytes in object storage
 * when S3 is configured; it is null when storage is not configured (the
 * extracted text is the grounding source of truth either way).
 */
export const assistantDocuments = pgTable(
  'assistant_documents',
  {
    id: typeIdWithDefault('assistant_document')('id').primaryKey(),
    title: text('title').notNull(),
    fileName: text('file_name').notNull(),
    mimeType: text('mime_type').notNull(),
    /** Object-storage key of the original upload; null when storage is unconfigured. */
    storageKey: text('storage_key'),
    /** Text extracted from the upload by the ingest job; what retrieval grounds on. Empty until ready. */
    content: text('content').notNull(),
    /**
     * `processing` while the ingest job reads the file, then `ready` or
     * `failed`. Rows from before background ingest default to `ready`.
     */
    status: text('status', { enum: ASSISTANT_DOCUMENT_STATUSES }).notNull().default('ready'),
    /** Why a `failed` document could not be read: one of ASSISTANT_DOCUMENT_FAILURE_REASONS. */
    failureReason: text('failure_reason', { enum: ASSISTANT_DOCUMENT_FAILURE_REASONS }),
    /** Size of the uploaded file in bytes; null for rows from before it was recorded. */
    byteSize: integer('byte_size'),
    /** Pages in a PDF, when the file shows them without decompressing; null otherwise. */
    pageCount: integer('page_count'),
    /** Bumped by Replace file; the ingest job writes only for the version it was queued for. */
    fileVersion: integer('file_version').notNull().default(1),
    /**
     * A replacement file waiting to be read, for a document that already
     * works: the document keeps serving its current file until the ingest
     * job swaps this one in. `pendingFileName` is set exactly while one waits.
     */
    pendingFileName: text('pending_file_name'),
    pendingMimeType: text('pending_mime_type'),
    /** Object-storage key of the waiting file; null when storage is unconfigured. */
    pendingStorageKey: text('pending_storage_key'),
    pendingByteSize: integer('pending_byte_size'),
    /** Why the last replacement file could not be read; the current file still serves. */
    replacementFailureReason: text('replacement_failure_reason', {
      enum: ASSISTANT_DOCUMENT_FAILURE_REASONS,
    }),
    /** Whether the customer-facing Agent may use it. Rows from before the flag serve both. */
    availableToAgent: boolean('available_to_agent').notNull().default(true),
    /** Whether Copilot (and the other teammate surfaces) may use it. */
    availableToCopilot: boolean('available_to_copilot').notNull().default(true),
    embedding: vector('embedding'),
    embeddingModel: text('embedding_model'),
    embeddingUpdatedAt: timestamp('embedding_updated_at', { withTimezone: true }),
    // Nulled on the uploader's deletion — the document outlives them.
    createdById: typeIdColumnNullable('principal')('created_by_id').references(() => principal.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    index('assistant_documents_embedding_hnsw_idx')
      .using('hnsw', sql`${table.embedding} vector_cosine_ops`)
      .where(sql`${table.embedding} IS NOT NULL`),
    check('assistant_documents_title_length_check', sql`char_length(${table.title}) <= 200`),
    // One stored file belongs to one document.
    uniqueIndex('assistant_documents_storage_key_uidx')
      .on(table.storageKey)
      .where(sql`${table.storageKey} IS NOT NULL`),
    uniqueIndex('assistant_documents_pending_storage_key_uidx')
      .on(table.pendingStorageKey)
      .where(sql`${table.pendingStorageKey} IS NOT NULL`),
  ]
)

export type AssistantDocument = typeof assistantDocuments.$inferSelect

/**
 * A signed upload handed to a browser and not yet confirmed. Confirming
 * deletes the row in the transaction that creates the document, so a key is
 * confirmed at most once; a sweep removes the stored object of one that never
 * was.
 */
export const assistantDocumentPendingUploads = pgTable('assistant_document_pending_uploads', {
  storageKey: text('storage_key').primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
})

/**
 * An upload's bytes, in parts of a few megabytes, waiting for the ingest job
 * when object storage is not configured. A database row is the one place both
 * a web replica and a worker can reach. The job deletes them when the document
 * is ready or has failed.
 */
export const assistantDocumentUploadParts = pgTable(
  'assistant_document_upload_parts',
  {
    documentId: typeIdColumn('assistant_document')('document_id').notNull(),
    fileVersion: integer('file_version').notNull(),
    part: integer('part').notNull(),
    bytes: bytea('bytes').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: 'assistant_document_upload_parts_pk',
      columns: [table.documentId, table.fileVersion, table.part],
    }),
    foreignKey({
      name: 'assistant_document_upload_parts_document_fk',
      columns: [table.documentId],
      foreignColumns: [assistantDocuments.id],
    }).onDelete('cascade'),
  ]
)

export const assistantDocumentsRelations = relations(assistantDocuments, ({ one }) => ({
  createdBy: one(principal, {
    fields: [assistantDocuments.createdById],
    references: [principal.id],
  }),
}))
