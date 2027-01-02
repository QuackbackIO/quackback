/**
 * Query-options factory for conversation attribute definitions — shared by the
 * settings page (full registry incl. archived), the inbox panel editor, and
 * the macro/workflow definition pickers (live definitions only).
 */
import type { TicketId } from '@quackback/ids'
import { queryOptions } from '@tanstack/react-query'
import {
  listConversationAttributesFn,
  listTicketAttributeDefinitionsFn,
  attributeValueCountsFn,
} from '@/lib/server/functions/conversation-attributes'

export type ConversationAttributeItem = Awaited<
  ReturnType<typeof listConversationAttributesFn>
>[number]

export const conversationAttributeQueries = {
  /** Live (non-archived) definitions, for pickers + the inbox editor. */
  live: (ticketId?: TicketId) =>
    queryOptions({
      queryKey: ['admin', 'conversation-attributes', 'live', ...(ticketId ? [ticketId] : [])],
      queryFn: () =>
        ticketId
          ? listTicketAttributeDefinitionsFn({ data: { ticketId } })
          : listConversationAttributesFn(),
      staleTime: 60_000,
    }),
  /** The full registry (archived included), for the settings page. */
  registry: () =>
    queryOptions({
      queryKey: ['admin', 'conversation-attributes', 'registry'],
      queryFn: () => listConversationAttributesFn({ data: { includeArchived: true } }),
    }),
  /** Phase 3 monitoring: per-option detection counts for one attribute over
   *  a rolling window, for the editor's read-only breakdown. */
  valueCounts: (key: string, sinceDays = 30) =>
    queryOptions({
      queryKey: ['admin', 'conversation-attributes', 'value-counts', key, sinceDays],
      queryFn: () => attributeValueCountsFn({ data: { key, sinceDays } }),
      staleTime: 30_000,
    }),
}
