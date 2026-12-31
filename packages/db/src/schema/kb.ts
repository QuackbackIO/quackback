import {
  pgTable,
  text,
  timestamp,
  integer,
  boolean,
  index,
  uniqueIndex,
  primaryKey,
  jsonb,
  uuid,
  customType,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { relations, sql } from 'drizzle-orm'
import { typeIdWithDefault, typeIdColumn, typeIdColumnNullable } from '@quackback/ids/drizzle'
import { principal } from './auth'
import type { TiptapContent } from '../types'

const tsvector = customType<{ data: string }>({
  dataType() {
    return 'tsvector'
  },
})

const vector = customType<{ data: number[] }>({
  dataType() {
    return 'vector(1536)'
  },
})

// ============================================
// Locale -> Postgres text-search config (domains/languages §2)
// ============================================

/**
 * Locale -> Postgres regconfig for per-locale keyword FTS: each language with
 * a stemmer every supported Postgres ships, by product code. Languages
 * without one (Chinese, Japanese, Korean, Thai, Polish, Ukrainian and the
 * rest) fall back to 'simple' (whitespace/punctuation tokens, no stemming,
 * no stopwords), never to English, whose stemming and stopwords mangle
 * another language's words. Codes the product has no catalogue for yet are
 * listed so a new language needs no migration. Every config here ships with
 * PostgreSQL 14, the oldest the product supports (search-regconfig.db.test
 * holds its list); estonian, added in Postgres 18, is left out until the
 * oldest supported Postgres has it.
 *
 * This is the single source of truth: {@link localeRegconfigCaseSql}
 * generates the CASE of the database function `kb_search_vector_v2` (0361)
 * that fills the search columns, and the help-center search service imports
 * it to build matching tsquery calls. Changing it means a migration that
 * replaces that function, and a startup backfill that refills the columns.
 */
export const LOCALE_TO_REGCONFIG: Record<string, string> = {
  en: 'english',
  de: 'german',
  fr: 'french',
  es: 'spanish',
  ar: 'arabic',
  ru: 'russian',
  nl: 'dutch',
  'pt-br': 'portuguese',
  'pt-pt': 'portuguese',
  da: 'danish',
  el: 'greek',
  fi: 'finnish',
  hu: 'hungarian',
  id: 'indonesian',
  it: 'italian',
  lt: 'lithuanian',
  nb: 'norwegian',
  ro: 'romanian',
  sv: 'swedish',
  tr: 'turkish',
  ca: 'catalan',
  hi: 'hindi',
  sr: 'serbian',
}

/** The regconfig for a language with no stemmer: words as written. */
export const FALLBACK_REGCONFIG = 'simple'

export function regconfigForLocale(locale: string): string {
  return Object.prototype.hasOwnProperty.call(LOCALE_TO_REGCONFIG, locale)
    ? LOCALE_TO_REGCONFIG[locale]
    : FALLBACK_REGCONFIG
}

/**
 * SQL `CASE <localeExpr> WHEN ... THEN '<regconfig>'::regconfig ... END`,
 * generated from {@link LOCALE_TO_REGCONFIG} so the search columns' fill
 * function and the raw migration SQL can never drift apart. Safe to inline directly
 * (no interpolated user input -- every value comes from the static map).
 *
 * The cast sits INSIDE each branch: casting a string literal to regconfig is
 * folded to a constant at parse time, which keeps the whole CASE immutable.
 * Casting the CASE RESULT (text -> regconfig at runtime) is only STABLE and
 * Postgres rejects it in an IMMUTABLE function (42P17).
 */
export function localeRegconfigCaseSql(localeExpr: string): string {
  const whens = Object.entries(LOCALE_TO_REGCONFIG)
    .filter(([, cfg]) => cfg !== FALLBACK_REGCONFIG)
    .map(([locale, cfg]) => `WHEN '${locale}' THEN '${cfg}'::regconfig`)
    .join(' ')
  return `CASE ${localeExpr} ${whens} ELSE '${FALLBACK_REGCONFIG}'::regconfig END`
}

// ============================================
// Help Center Categories
// ============================================

export const helpCenterCategories = pgTable(
  'kb_categories',
  {
    id: typeIdWithDefault('kb_category')('id').primaryKey(),
    parentId: typeIdColumnNullable('kb_category')('parent_id').references(
      (): AnyPgColumn => helpCenterCategories.id,
      { onDelete: 'set null' }
    ),
    slug: text('slug').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    icon: text('icon'),
    isPublic: boolean('is_public').default(true).notNull(),
    // Segments a PUBLIC category is restricted to; [] = everyone. Ignored when
    // isPublic=false (team-only). Articles inherit their category's gate.
    segmentIds: jsonb('segment_ids').$type<string[]>().notNull().default([]),
    position: integer('position').default(0).notNull(),
    /** Public numeric id used in `/hc/{locale}/collections/{urlId}-{slug}`. */
    urlId: integer('url_id').generatedByDefaultAsIdentity().notNull(),
    /**
     * The language of the collection's own name and description: the main
     * language, unless the main language changed and the collection had no
     * version in the new one.
     */
    locale: text('locale').notNull().default('en'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('kb_categories_slug_idx').on(table.slug),
    uniqueIndex('kb_categories_url_id_idx').on(table.urlId),
    index('kb_categories_position_idx').on(table.position),
    index('kb_categories_deleted_at_idx').on(table.deletedAt),
    index('kb_categories_parent_id_idx').on(table.parentId),
  ]
)

// ============================================
// Help Center Articles
// ============================================

export const helpCenterArticles = pgTable(
  'kb_articles',
  {
    id: typeIdWithDefault('article')('id').primaryKey(),
    categoryId: typeIdColumn('kb_category')('category_id')
      .notNull()
      .references(() => helpCenterCategories.id, { onDelete: 'cascade' }),
    slug: text('slug').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    position: integer('position'),
    content: text('content').notNull(),
    contentJson: jsonb('content_json').$type<TiptapContent>(),
    principalId: typeIdColumn('principal')('principal_id')
      .notNull()
      .references(() => principal.id, { onDelete: 'restrict' }),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    // Segments a PUBLISHED article is restricted to; [] = everyone. Layers on
    // top of the parent category's gate: a public reader must pass both.
    segmentIds: jsonb('segment_ids').$type<string[]>().notNull().default([]),
    viewCount: integer('view_count').default(0).notNull(),
    helpfulCount: integer('helpful_count').default(0).notNull(),
    notHelpfulCount: integer('not_helpful_count').default(0).notNull(),
    /** Public numeric id used in `/hc/{locale}/articles/{urlId}-{slug}`. */
    urlId: integer('url_id').generatedByDefaultAsIdentity().notNull(),
    /**
     * The language of the article's own text: the main language, unless the
     * main language changed and the article had no version in the new one.
     * Search stems the article by it.
     */
    locale: text('locale').notNull().default('en'),
    /**
     * Counts changes to the text translations are made from (title,
     * description, body). Other edits leave it alone, so translations stay
     * current when the article moves or its audience changes.
     */
    textRevision: integer('text_revision').notNull().default(1),
    /**
     * Title (weight A) and body (B) as words, by the row's language. Filled
     * on every write by a trigger (0361); NULL on a row stored before the
     * column existed until the search-vector backfill reaches it, so read it
     * through `help-center-search-vector.ts`, never directly.
     */
    searchVector: tsvector('search_vector_v2'),
    embedding: vector('embedding'),
    embeddingModel: text('embedding_model'),
    embeddingUpdatedAt: timestamp('embedding_updated_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (table) => [
    uniqueIndex('kb_articles_slug_idx').on(table.slug),
    uniqueIndex('kb_articles_url_id_idx').on(table.urlId),
    index('kb_articles_principal_id_idx').on(table.principalId),
    index('kb_articles_published_at_idx').on(table.publishedAt),
    index('kb_articles_deleted_at_idx').on(table.deletedAt),
    index('kb_articles_category_published_idx').on(table.categoryId, table.publishedAt),
    index('kb_articles_category_position_idx').on(table.categoryId, table.position),
    index('kb_articles_search_vector_v2_idx').using('gin', table.searchVector),
    // The rows the search-vector backfill has not reached: empty once it is done.
    index('kb_articles_search_vector_v2_pending_idx')
      .on(table.id)
      .where(sql`${table.searchVector} IS NULL`),
    // Workspace search: a title containing the query anywhere inside (0309).
    index('kb_articles_title_trgm_idx').using('gin', table.title.op('gin_trgm_ops')),
    index('kb_articles_embedding_hnsw_idx')
      .using('hnsw', sql`${table.embedding} vector_cosine_ops`)
      .where(sql`${table.embedding} IS NOT NULL`),
  ]
)

// ============================================
// Article Feedback (helpful/not helpful)
// ============================================

export const helpCenterArticleFeedback = pgTable(
  'kb_article_feedback',
  {
    id: typeIdWithDefault('kb_article_feedback')('id').primaryKey(),
    articleId: typeIdColumn('article')('article_id')
      .notNull()
      .references(() => helpCenterArticles.id, { onDelete: 'cascade' }),
    principalId: typeIdColumnNullable('principal')('principal_id').references(() => principal.id, {
      onDelete: 'set null',
    }),
    helpful: boolean('helpful').notNull(),
    /**
     * Free-text explanation of an unhelpful vote. Null on helpful votes and on
     * unhelpful votes whose author never elaborated -- a reason belongs to the
     * unhelpful vote it explains, so flipping a vote to helpful clears it.
     */
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('kb_article_feedback_unique_idx').on(table.articleId, table.principalId),
    // Backs the admin-side reason list for one article (newest first).
    index('kb_article_feedback_reason_idx')
      .on(table.articleId, table.createdAt)
      .where(sql`${table.reason} IS NOT NULL`),
  ]
)

// ============================================
// Redirect Rules (domains/languages §2)
// ============================================

/**
 * @deprecated Help center redirect rules are hidden from the admin UI and
 * will be removed (table dropped in a later migration).
 *
 * Admin-defined path -> published article|category 301s for the /hc site.
 * `targetType`/`targetId` is a polymorphic reference with no FK constraint
 * (a single FK can't span kb_articles and kb_categories) -- the owning
 * article/category service deletes orphaned rules explicitly on hard delete.
 */
export const helpCenterRedirectRules = pgTable(
  'hc_redirect_rules',
  {
    id: typeIdWithDefault('hc_redirect_rule')('id').primaryKey(),
    path: text('path').notNull(),
    targetType: text('target_type').$type<'article' | 'category'>().notNull(),
    targetId: text('target_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('hc_redirect_rules_path_idx').on(table.path),
    index('hc_redirect_rules_target_idx').on(table.targetType, table.targetId),
  ]
)

// ============================================
// Visitor Search Queries
// ============================================

/**
 * Append-only log of visitor help-center searches (portal /hc box and
 * widget). `normalizedQuery` (trimmed, whitespace-collapsed, lowercased) is
 * the grouping key for the admin search-term analytics; `query` keeps a raw
 * exemplar for display. No principal reference: visitors are usually
 * anonymous, so rows carry no identity at all. Plain uuid PK — a typeId
 * prefix buys nothing on a high-volume log table.
 */
export const helpCenterSearchQueries = pgTable(
  'kb_search_queries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    query: text('query').notNull(),
    normalizedQuery: text('normalized_query').notNull(),
    locale: text('locale').notNull(),
    resultsCount: integer('results_count').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // Backs the admin aggregation's time-window filter.
    index('kb_search_queries_created_at_idx').on(table.createdAt),
  ]
)

// ============================================
// Translations (domains/languages §2)
// ============================================

/** The main text a translation was made from (see kb_article_translations.source_text). */
export interface TranslationSourceText {
  title: string
  description: string | null
  /** Markdown. */
  content: string
}

/** A problem the translation checks found, with what it concerns. */
export interface TranslationCheckProblem {
  code:
    | 'empty'
    | 'code_block_changed'
    | 'link_missing'
    | 'image_missing'
    | 'embed_missing'
    | 'headings_changed'
    | 'term_changed'
  /** The code, link or image target, or heading outline, the problem is about. */
  detail?: string
}

/** The outcome of the checks on an AI translation (see kb_article_translations.check_result). */
export interface TranslationCheckResult {
  ok: boolean
  problems: TranslationCheckProblem[]
}

/**
 * Per-article translation variants (not chrome-only): default locale content
 * lives on kb_articles itself; every additional locale is a row here.
 * `status` is independent of the base article's publishedAt -- a translation
 * can be a draft while the base article is published, or vice versa. Only
 * `published` translations are visible on the public /hc/{locale} site.
 */
export const helpCenterArticleTranslations = pgTable(
  'kb_article_translations',
  {
    id: typeIdWithDefault('kb_article_translation')('id').primaryKey(),
    articleId: typeIdColumn('article')('article_id')
      .notNull()
      .references(() => helpCenterArticles.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    title: text('title').notNull().default(''),
    description: text('description'),
    content: text('content').notNull().default(''),
    contentJson: jsonb('content_json').$type<TiptapContent>(),
    status: text('status').$type<'draft' | 'published'>().notNull().default('draft'),
    /** The article's text_revision this translation was made from. Lower means it needs an update. */
    sourceRevision: integer('source_revision').notNull().default(1),
    /** The article's text at sourceRevision, for showing what changed since. */
    sourceText: jsonb('source_text').$type<TranslationSourceText>(),
    /**
     * An AI update waiting for review. The live columns above are what
     * readers see until a person publishes it. After a discard only
     * pendingSourceRevision stays, so the automatic upkeep skips that version.
     */
    pendingTitle: text('pending_title'),
    pendingDescription: text('pending_description'),
    pendingContent: text('pending_content'),
    pendingContentJson: jsonb('pending_content_json').$type<TiptapContent>(),
    pendingSourceRevision: integer('pending_source_revision'),
    pendingSourceText: jsonb('pending_source_text').$type<TranslationSourceText>(),
    pendingAt: timestamp('pending_at', { withTimezone: true }),
    /** Checks on the latest AI text of this row: the pending update, else the AI draft. */
    checkResult: jsonb('check_result').$type<TranslationCheckResult>(),
    /**
     * Title (weight A) and body (B) as words, by the row's language. Filled
     * on every write by a trigger (0361); NULL on a row stored before the
     * column existed until the search-vector backfill reaches it, so read it
     * through `help-center-search-vector.ts`, never directly.
     */
    searchVector: tsvector('search_vector_v2'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('kb_article_translations_unique_idx').on(table.articleId, table.locale),
    index('kb_article_translations_locale_idx').on(table.locale),
    index('kb_article_translations_search_vector_v2_idx').using('gin', table.searchVector),
    index('kb_article_translations_search_vector_v2_pending_idx')
      .on(table.id)
      .where(sql`${table.searchVector} IS NULL`),
  ]
)

/**
 * Per-category translation variants. No `status` column -- a category's
 * presence in a locale is purely "does a translation row with a non-empty
 * name exist", per the homepage visibility gate (domains/languages §1).
 */
export const helpCenterCategoryTranslations = pgTable(
  'kb_category_translations',
  {
    id: typeIdWithDefault('kb_category_translation')('id').primaryKey(),
    categoryId: typeIdColumn('kb_category')('category_id')
      .notNull()
      .references(() => helpCenterCategories.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    name: text('name').notNull().default(''),
    description: text('description'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('kb_category_translations_unique_idx').on(table.categoryId, table.locale),
    index('kb_category_translations_locale_idx').on(table.locale),
  ]
)

/**
 * An automatic AI translation of an article that failed at the article's
 * text_revision `sourceRevision`. The daily catch-up retries it no earlier
 * than `nextRetryAt`; any translation written for the language deletes the row.
 */
export const helpCenterTranslationFailures = pgTable(
  'kb_translation_failures',
  {
    articleId: typeIdColumn('article')('article_id')
      .notNull()
      .references(() => helpCenterArticles.id, { onDelete: 'cascade' }),
    locale: text('locale').notNull(),
    sourceRevision: integer('source_revision').notNull(),
    failures: integer('failures').notNull().default(1),
    lastFailedAt: timestamp('last_failed_at', { withTimezone: true }).defaultNow().notNull(),
    nextRetryAt: timestamp('next_retry_at', { withTimezone: true }).notNull(),
  },
  (table) => [primaryKey({ columns: [table.articleId, table.locale] })]
)

// ============================================
// Relations
// ============================================

export const helpCenterCategoriesRelations = relations(helpCenterCategories, ({ one, many }) => ({
  parent: one(helpCenterCategories, {
    fields: [helpCenterCategories.parentId],
    references: [helpCenterCategories.id],
    relationName: 'categoryParent',
  }),
  children: many(helpCenterCategories, { relationName: 'categoryParent' }),
  articles: many(helpCenterArticles),
  translations: many(helpCenterCategoryTranslations),
}))

export const helpCenterArticlesRelations = relations(helpCenterArticles, ({ one, many }) => ({
  category: one(helpCenterCategories, {
    fields: [helpCenterArticles.categoryId],
    references: [helpCenterCategories.id],
  }),
  author: one(principal, {
    fields: [helpCenterArticles.principalId],
    references: [principal.id],
    relationName: 'helpCenterArticleAuthor',
  }),
  feedback: many(helpCenterArticleFeedback),
  translations: many(helpCenterArticleTranslations),
}))

export const helpCenterArticleFeedbackRelations = relations(
  helpCenterArticleFeedback,
  ({ one }) => ({
    article: one(helpCenterArticles, {
      fields: [helpCenterArticleFeedback.articleId],
      references: [helpCenterArticles.id],
    }),
    principal: one(principal, {
      fields: [helpCenterArticleFeedback.principalId],
      references: [principal.id],
      relationName: 'helpCenterFeedbackPrincipal',
    }),
  })
)

export const helpCenterArticleTranslationsRelations = relations(
  helpCenterArticleTranslations,
  ({ one }) => ({
    article: one(helpCenterArticles, {
      fields: [helpCenterArticleTranslations.articleId],
      references: [helpCenterArticles.id],
    }),
  })
)

export const helpCenterCategoryTranslationsRelations = relations(
  helpCenterCategoryTranslations,
  ({ one }) => ({
    category: one(helpCenterCategories, {
      fields: [helpCenterCategoryTranslations.categoryId],
      references: [helpCenterCategories.id],
    }),
  })
)
