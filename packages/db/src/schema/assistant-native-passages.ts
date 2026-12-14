import { sql } from 'drizzle-orm'
import {
  pgTable,
  uuid,
  integer,
  text,
  timestamp,
  customType,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core'
import { typeIdColumnNullable } from '@quackback/ids/drizzle'
import { helpCenterArticles } from './kb'
import { posts } from './posts'
import { changelogEntries } from './changelog'

const vector = customType<{ data: number[] }>({ dataType: () => 'vector(1536)' })

// Ordinal -1 is a pending split. An edit replaces all passages with this marker
// in the same transaction, even when the writer is an older app replica.
export const assistantNativePassages = pgTable(
  'assistant_native_passages',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    articleId: typeIdColumnNullable('article')('article_id').references(
      () => helpCenterArticles.id,
      { onDelete: 'cascade' }
    ),
    postId: typeIdColumnNullable('post')('post_id').references(() => posts.id, {
      onDelete: 'cascade',
    }),
    changelogId: typeIdColumnNullable('changelog')('changelog_id').references(
      () => changelogEntries.id,
      { onDelete: 'cascade' }
    ),
    ordinal: integer('ordinal').notNull().default(-1),
    heading: text('heading'),
    content: text('content').notNull().default(''),
    embedding: vector('embedding'),
    embeddingModel: text('embedding_model'),
    embeddingUpdatedAt: timestamp('embedding_updated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    check(
      'native_passage_parent',
      sql`num_nonnulls(${t.articleId},${t.postId},${t.changelogId}) = 1`
    ),
    index('native_passage_pending')
      .on(t.createdAt, t.id)
      .where(sql`${t.ordinal} = -1`),
    index('native_passage_words').using('gin', sql`to_tsvector('simple',${t.content})`),
    ...(['article', 'post', 'changelog'] as const).flatMap((kind) => {
      const col = t[`${kind}Id` as const]
      return [
        uniqueIndex(`native_passage_${kind}`)
          .on(col, t.ordinal)
          .where(sql`${col} IS NOT NULL`),
        index(`native_passage_${kind}_vectors`)
          .using('hnsw', sql`${t.embedding} vector_cosine_ops`)
          .where(sql`${col} IS NOT NULL AND ${t.embedding} IS NOT NULL`),
      ]
    }),
  ]
)
