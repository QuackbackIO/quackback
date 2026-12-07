/**
 * Every startup backfill this build runs, in the order the pass enqueues them.
 *
 * Add an entry here, never a data change over a hot table in a numbered
 * migration (`packages/db/MIGRATIONS.md`). Each entry's walks must pass the
 * shared backfill test (`__tests__/batched.test.ts`).
 */
import type { BatchedBackfill } from './batched'
import { ticketFirstResponseBackfill } from '@/lib/server/domains/tickets/ticket-first-response.backfill'
import {
  assistantDocumentChunksBackfill,
  assistantWebSourceChunksBackfill,
} from '@/lib/server/domains/assistant/knowledge-chunks.backfill'
import {
  assistantGuidanceAvailabilityBackfill,
  assistantSnippetAvailabilityBackfill,
} from '@/lib/server/domains/assistant/availability.backfill'
import { assistantWebsitesBackfill } from '@/lib/server/domains/assistant/websites.backfill'
import { assistantWebsitesCrawlCapBackfill } from '@/lib/server/domains/assistant/websites-crawl-cap.backfill'
import {
  helpCenterArticleSearchVectorBackfill,
  helpCenterTranslationSearchVectorBackfill,
} from '@/lib/server/domains/help-center/help-center-search-vector.backfill'

export const BATCHED_BACKFILLS: readonly BatchedBackfill[] = [
  ticketFirstResponseBackfill,
  assistantDocumentChunksBackfill,
  assistantWebSourceChunksBackfill,
  assistantSnippetAvailabilityBackfill,
  assistantGuidanceAvailabilityBackfill,
  assistantWebsitesBackfill,
  assistantWebsitesCrawlCapBackfill,
  helpCenterArticleSearchVectorBackfill,
  helpCenterTranslationSearchVectorBackfill,
]
