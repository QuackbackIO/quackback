import {
  pgTable,
  text,
  boolean,
  timestamp,
  integer,
  index,
  uniqueIndex,
  jsonb,
  foreignKey,
  customType,
} from 'drizzle-orm/pg-core'
import { relations, sql } from 'drizzle-orm'
import { typeIdWithDefault, typeIdColumn, typeIdColumnNullable } from '@quackback/ids/drizzle'
import { principal } from './auth'
import { posts } from './posts'
import type { TiptapContent } from '../types'
import type { TranslationCheckResult } from './kb'

/** pgvector column, 1536 dims (OpenAI text-embedding-3-small). Local to this
 *  file, mirroring the per-schema-file `vector` customType convention (see
 *  conversation-summary.ts / posts.ts / kb.ts). Populated on publish/edit by
 *  `changelog-embedding.service.ts` (Quackback AI Phase 4: changelog grounding);
 *  drafts stay null until they are next published. */
const vector = customType<{ data: number[] }>({
  dataType() {
    return 'vector(1536)'
  },
})

export const changelogEntries = pgTable(
  'changelog_entries',
  {
    id: typeIdWithDefault('changelog')('id').primaryKey(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    // Rich content stored as TipTap JSON (optional, for rich text support)
    contentJson: jsonb('content_json').$type<TiptapContent>(),
    // Author tracking (principal who created/last edited - only shown in admin views)
    principalId: typeIdColumnNullable('principal')('principal_id').references(() => principal.id, {
      onDelete: 'set null',
    }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    displayDate: timestamp('display_date', { withTimezone: true }),
    // Null on older entries without a recoverable choice. Never assume consent to send.
    notifyOnPublish: boolean('notify_on_publish'),
    // First publication claimed, including an intentional quiet publication.
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    // Soft delete support
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    // View count for analytics (incremented on public/widget page load)
    viewCount: integer('view_count').default(0).notNull(),
    // Optional hero image rendered at the top of the public entry detail page.
    featuredImageUrl: text('featured_image_url'),
    // Publish-notification targeting: a non-empty list restricts the
    // subscriber fan-out (email + in-app) to principals holding at least one
    // of these segments. [] = broadcast to every subscriber. Same "segment
    // list, [] = everyone" convention as the segment-gate primitive.
    segmentIds: jsonb('segment_ids').$type<string[]>().notNull().default([]),
    // Whether the widget's "What's new" card above the launcher may announce
    // this entry (when the workspace turns that card on). Off still counts the
    // entry as unread and lists it in the widget's changelog (0324).
    announceOnLauncher: boolean('announce_on_launcher').notNull().default(true),
    // Semantic embedding for Quackback AI grounding. Embedded on
    // publish/edit; drafts stay null. Track the model version so a re-embed
    // can find rows without losing data (mirrors posts.embedding_model).
    embedding: vector('embedding'),
    embeddingModel: text('embedding_model'),
    embeddingUpdatedAt: timestamp('embedding_updated_at', { withTimezone: true }),
    // The language the entry's own title and body are written in (0358). Set
    // to the main language when the entry is created and kept when the main
    // language changes.
    locale: text('locale').notNull().default('en'),
    // Counts changes to the title and body, so a version made from an older
    // revision needs an update (lib/server/translation/text-revision.ts).
    textRevision: integer('text_revision').notNull().default(1),
  },
  (table) => [
    index('changelog_published_at_idx').on(table.publishedAt),
    index('changelog_principal_id_idx').on(table.principalId),
    index('changelog_deleted_at_idx').on(table.deletedAt),
    // Full-text search (0309): the expression listChangelogs and workspace search match on.
    index('changelog_entries_search_idx').using(
      'gin',
      sql`to_tsvector('english', coalesce(${table.title}, '') || ' ' || coalesce(${table.content}, ''))`
    ),
    // Word search for the assistant, in any language (assistant/keyword-search.ts,
    // 0336). The content is capped so a huge entry cannot pass the tsvector size limit.
    index('changelog_entries_simple_fts_idx').using(
      'gin',
      sql`to_tsvector('simple', ${table.title} || ' ' || left(${table.content}, 100000))`
    ),
    // Workspace search: a title containing the query anywhere inside (0309).
    index('changelog_entries_title_trgm_idx').using('gin', table.title.op('gin_trgm_ops')),
    index('changelog_embedding_hnsw_idx')
      .using('hnsw', sql`${table.embedding} vector_cosine_ops`)
      .where(sql`${table.embedding} IS NOT NULL`),
  ]
)

/** An entry's title and body at the revision a version was made from. */
export interface ChangelogSourceText {
  title: string
  /** Markdown. */
  content: string
}

/**
 * An entry's version in one more language (0358). The entry's own title and
 * body, in `changelog_entries.locale`, are not a row here. A published
 * version shows to readers of its language once the entry is published; a
 * draft shows only to the team.
 */
export const changelogEntryTranslations = pgTable(
  'changelog_entry_translations',
  {
    id: typeIdWithDefault('changelog_translation')('id').primaryKey(),
    changelogEntryId: typeIdColumn('changelog')('changelog_entry_id').notNull(),
    locale: text('locale').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull().default(''),
    contentJson: jsonb('content_json').$type<TiptapContent>(),
    status: text('status').$type<'draft' | 'published'>().notNull().default('draft'),
    /** The entry's text_revision this version was made from. Lower means it needs an update. */
    sourceRevision: integer('source_revision').notNull().default(1),
    sourceText: jsonb('source_text').$type<ChangelogSourceText>(),
    /** Checks on an AI draft's text; null for a version a person wrote. */
    checkResult: jsonb('check_result').$type<TranslationCheckResult>(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Named to match the migration's constraint (63-char pg truncation).
    foreignKey({
      name: 'changelog_entry_translations_entry_fkey',
      columns: [table.changelogEntryId],
      foreignColumns: [changelogEntries.id],
    }).onDelete('cascade'),
    uniqueIndex('changelog_entry_translations_entry_locale_idx').on(
      table.changelogEntryId,
      table.locale
    ),
  ]
)

// Junction table for linking changelog entries to shipped posts
export const changelogEntryPosts = pgTable(
  'changelog_entry_posts',
  {
    changelogEntryId: typeIdColumn('changelog')('changelog_entry_id').notNull(),
    postId: typeIdColumn('post')('post_id')
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Named to match the migration's constraint (63-char pg truncation).
    foreignKey({
      name: 'changelog_entry_posts_changelog_entry_id_changelog_entries_id_f',
      columns: [table.changelogEntryId],
      foreignColumns: [changelogEntries.id],
    }).onDelete('cascade'),
    uniqueIndex('changelog_entry_posts_pk').on(table.changelogEntryId, table.postId),
    index('changelog_entry_posts_post_id_idx').on(table.postId),
  ]
)

export const changelogEntriesRelations = relations(changelogEntries, ({ one, many }) => ({
  author: one(principal, {
    fields: [changelogEntries.principalId],
    references: [principal.id],
    relationName: 'changelogAuthor',
  }),
  linkedPosts: many(changelogEntryPosts),
  translations: many(changelogEntryTranslations),
}))

export const changelogEntryTranslationsRelations = relations(
  changelogEntryTranslations,
  ({ one }) => ({
    changelogEntry: one(changelogEntries, {
      fields: [changelogEntryTranslations.changelogEntryId],
      references: [changelogEntries.id],
    }),
  })
)

export const changelogEntryPostsRelations = relations(changelogEntryPosts, ({ one }) => ({
  changelogEntry: one(changelogEntries, {
    fields: [changelogEntryPosts.changelogEntryId],
    references: [changelogEntries.id],
  }),
  post: one(posts, {
    fields: [changelogEntryPosts.postId],
    references: [posts.id],
  }),
}))
