import {
  pgTable,
  text,
  timestamp,
  boolean,
  index,
  uniqueIndex,
  jsonb,
  foreignKey,
} from 'drizzle-orm/pg-core'
import { typeIdWithDefault, typeIdColumn } from '@quackback/ids/drizzle'
import { posts } from './posts'
import type { TiptapContent } from '../types'

/**
 * A feedback post translated into one reader language, made the first time
 * a reader of that language needs it and kept. A row made for a list holds
 * the title only (`content` null); a row made for the post page holds the
 * body too. `sameLanguage` records a post already written in that language,
 * so it is not sent to the model again. `sourceHash` covers the post's title
 * and body when the row was made: a row whose hash no longer matches the post
 * is stale, never shown, and refreshed the next time a reader needs it.
 */
export const postTranslations = pgTable(
  'post_translations',
  {
    id: typeIdWithDefault('post_translation')('id').primaryKey(),
    postId: typeIdColumn('post')('post_id').notNull(),
    locale: text('locale').notNull(),
    title: text('title').notNull(),
    /**
     * The translated body as Markdown; null on a title-only row, and empty on
     * a same-language row the post page made (it read the body, a list did not).
     */
    content: text('content'),
    contentJson: jsonb('content_json').$type<TiptapContent>(),
    sameLanguage: boolean('same_language').default(false).notNull(),
    sourceHash: text('source_hash').notNull(),
    /** The model that made the row. */
    model: text('model'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'post_translations_post_id_fkey',
      columns: [table.postId],
      foreignColumns: [posts.id],
    }).onDelete('cascade'),
    uniqueIndex('post_translations_post_locale_idx').on(table.postId, table.locale),
    index('post_translations_updated_at_idx').on(table.updatedAt),
  ]
)

export type PostTranslation = typeof postTranslations.$inferSelect
