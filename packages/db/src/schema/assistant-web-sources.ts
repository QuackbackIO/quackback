/**
 * Web sources — public pages an admin adds by URL for Quinn to ground
 * answers on, alongside the knowledge base and snippets. The crawled text
 * (extracted at add time by `assistant/web-source.service.ts`, through the
 * SSRF guard) is what retrieval searches; the original URL is what a
 * citation links back to. Content is public by construction (the page was
 * publicly fetchable), so rows carry no audience tier.
 */
import { pgTable, text, boolean, timestamp, index, uniqueIndex } from 'drizzle-orm/pg-core'
import { typeIdWithDefault, typeIdColumnNullable } from '@quackback/ids/drizzle'
import { principal } from './auth'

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
  ]
)

export type AssistantWebSource = typeof assistantWebSources.$inferSelect
