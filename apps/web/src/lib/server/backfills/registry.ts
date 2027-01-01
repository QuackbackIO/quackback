/**
 * Every startup backfill this build runs, in the order the pass enqueues them.
 *
 * Add an entry here, never a data change over a hot table in a numbered
 * migration (`packages/db/MIGRATIONS.md`). Each entry's walks must pass the
 * shared backfill test (`__tests__/batched.test.ts`).
 */
import type { BatchedBackfill } from './batched'
import { nativePassageBackfills } from '@/lib/server/domains/assistant/native-passages.backfill'
import { ticketFirstResponseBackfill } from '@/lib/server/domains/tickets/ticket-first-response.backfill'
import { pairAttributesBackfill } from '@/lib/server/domains/tickets/pair-attributes.backfill'
import { conversationPreviewMentionsBackfill } from '@/lib/server/domains/conversation/conversation-preview-mentions.backfill'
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
  helpCenterComputedTranslationSearchVectorBackfill,
  helpCenterTranslationSearchVectorBackfill,
} from '@/lib/server/domains/help-center/help-center-search-vector.backfill'

export const BATCHED_BACKFILLS: readonly BatchedBackfill[] = [
  // First: until they finish, help center search reads an older or computed
  // vector for each row they have not reached. The computed ones cost the
  // most per search, so their walk goes first.
  helpCenterComputedTranslationSearchVectorBackfill,
  helpCenterArticleSearchVectorBackfill,
  helpCenterTranslationSearchVectorBackfill,
  ticketFirstResponseBackfill,
  pairAttributesBackfill,
  conversationPreviewMentionsBackfill,
  assistantDocumentChunksBackfill,
  assistantWebSourceChunksBackfill,
  assistantSnippetAvailabilityBackfill,
  assistantGuidanceAvailabilityBackfill,
  assistantWebsitesBackfill,
  assistantWebsitesCrawlCapBackfill,
  ...nativePassageBackfills,
]
