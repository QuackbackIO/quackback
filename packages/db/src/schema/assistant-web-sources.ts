/**
 * Websites and their pages. A website (`assistant_websites`) is what an admin
 * adds: a seed address, whole site or one page, path filters and who may use
 * it. Its pages (`assistant_web_sources`) are what retrieval reads, one row per
 * page, re-read every week (`assistant/website-sync.ts`).
 *
 * Web sources — public pages an admin adds by URL for Quackback AI to ground
 * answers on, alongside the knowledge base and snippets. The crawled text
 * (extracted at add time by `assistant/web-source.service.ts`, through the
 * SSRF guard) is what retrieval searches; the original URL is what a
 * citation links back to. Each page says whether the Agent, Copilot or both
 * may use it (`available_to_*`).
 */
import {
  pgTable,
  text,
  boolean,
  integer,
  timestamp,
  index,
  uniqueIndex,
  check,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { typeIdWithDefault, typeIdColumnNullable } from '@quackback/ids/drizzle'
import { principal } from './auth'

/** How a website is read: by following its links, or its seed page alone. */
export type AssistantWebsiteMode = 'site' | 'page'

/** Why a page could not be read on its last sync. */
export type WebPageFailureReason =
  | 'not_found'
  | 'moved'
  | 'forbidden'
  | 'http_error'
  | 'not_html'
  | 'no_text'
  | 'blocked'
  | 'unreachable'
  | 'error'

export const assistantWebsites = pgTable(
  'assistant_websites',
  {
    id: typeIdWithDefault('assistant_website')('id').primaryKey(),
    seedUrl: text('seed_url').notNull(),
    /** `site` follows same-origin links from the seed; `page` reads the seed alone. */
    mode: text('mode').$type<AssistantWebsiteMode>().notNull(),
    /** Path globs (`*` wildcard) a discovered link must match; empty admits every path. */
    includePaths: text('include_paths').array().notNull().default([]),
    /** Path globs a discovered link must not match; an exclude always wins. */
    excludePaths: text('exclude_paths').array().notNull().default([]),
    /** New pages a sync may add, while the site has fewer than this. */
    maxPages: integer('max_pages').notNull().default(25),
    /**
     * A sync re-reads the pages it has and adds none. Set on the websites made
     * from pages stored before websites existed, whose path filters are unknown.
     */
    refreshOnly: boolean('refresh_only').notNull().default(false),
    /** What a page this website adds is given. A sync never changes a stored page's. */
    availableToAgent: boolean('available_to_agent').notNull().default(true),
    availableToCopilot: boolean('available_to_copilot').notNull().default(true),
    /** `syncing` from the moment a sync is asked for until it finishes. */
    status: text('status').$type<'idle' | 'syncing'>().notNull().default('idle'),
    /** When the current sync was asked for; a stale one no longer blocks the next. */
    syncRequestedAt: timestamp('sync_requested_at', { withTimezone: true }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true }),
    /** The last crawl stopped at `maxPages` with links it had not read. */
    pageLimitReached: boolean('page_limit_reached').notNull().default(false),
    /** The host a website made from older pages groups (the startup backfill's key). */
    backfillKey: text('backfill_key'),
    // Nulled on the author's deletion — the website outlives them.
    createdById: typeIdColumnNullable('principal')('created_by_id').references(() => principal.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('assistant_websites_backfill_key_uidx')
      .on(table.backfillKey)
      .where(sql`${table.backfillKey} IS NOT NULL`),
    index('assistant_websites_last_synced_idx').on(table.lastSyncedAt),
    check('assistant_websites_mode_check', sql`${table.mode} IN ('site', 'page')`),
    check('assistant_websites_status_check', sql`${table.status} IN ('idle', 'syncing')`),
  ]
)

export type AssistantWebsite = typeof assistantWebsites.$inferSelect

export const assistantWebSources = pgTable(
  'assistant_web_sources',
  {
    id: typeIdWithDefault('assistant_web_source')('id').primaryKey(),
    url: text('url').notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** Whether the customer-facing Agent may use it. Rows from before the flag serve both. */
    availableToAgent: boolean('available_to_agent').notNull().default(true),
    /** Whether Copilot (and the other teammate surfaces) may use it. */
    availableToCopilot: boolean('available_to_copilot').notNull().default(true),
    fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
    /** The website the page belongs to. Null only for a page stored before websites existed. */
    websiteId: typeIdColumnNullable('assistant_website')('website_id').references(
      () => assistantWebsites.id,
      { onDelete: 'cascade' }
    ),
    /** Hash of the title and text the passages were cut from; a sync re-embeds only on change. */
    contentHash: text('content_hash'),
    /** Set while the page failed its last read; the last good text is kept and still used. */
    failureReason: text('failure_reason').$type<WebPageFailureReason>(),
    /** When the page's current run of failures (of one kind: gone, or not) began. */
    failedAt: timestamp('failed_at', { withTimezone: true }),
    /** Syncs in a row that found the page gone (404/410, moved, behind a sign-in). */
    missingCount: integer('missing_count').notNull().default(0),
    /** The sync run that last counted this page, so a retried run does not count it twice. */
    lastSyncRun: text('last_sync_run'),
    // Nulled on the author's deletion — the source outlives them.
    createdById: typeIdColumnNullable('principal')('created_by_id').references(() => principal.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('assistant_web_sources_url_uidx').on(table.url),
    index('assistant_web_sources_enabled_idx').on(table.enabled),
    index('assistant_web_sources_website_idx').on(table.websiteId),
  ]
)

export type AssistantWebSource = typeof assistantWebSources.$inferSelect
