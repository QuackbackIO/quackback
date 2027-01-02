/**
 * Query-options factory for the support inbox — the single source of truth for
 * its query keys + fetchers, shared by the route loader (SSR prefetch via
 * ensureQueryData) and the page components (useQuery). Both sides referencing
 * the same factory is what makes the loader's prefetch hydrate the component's
 * read instead of triggering a second client-side fetch.
 *
 * The keys are deliberately identical to the inline ones the inbox shipped with
 * (conversation-inbox.test.ts pins them) so SSE cache writes, invalidations, and the
 * per-scope conversation memory keep matching.
 */
import { hashKey, queryOptions } from '@tanstack/react-query'
import type { ConversationId, CompanyId } from '@quackback/ids'
import {
  listConversationsFn,
  getConversationFn,
  fetchAssistantInboxCountsFn,
} from '@/lib/server/functions/conversation'
import { fetchConversationTagsWithCountsFn } from '@/lib/server/functions/conversation-tags'
import { fetchInboxSegmentsWithCountsFn } from '@/lib/server/functions/conversation-segments'
import { listConversationViewsFn } from '@/lib/server/functions/conversation-views'
import {
  inboxNavKey,
  buildListParams,
  type InboxNavItem,
  type StatusFilter,
  type AiBucket,
} from '@/lib/client/conversation/inbox-scope'
import { conversationKeys } from '@/lib/client/queries/conversation-keys'
import { retryUnlessNotFound } from '@/lib/client/queries/inbox'
import {
  conversationPanelsToLoad,
  seedConversationPanels,
} from '@/lib/client/queries/conversation-panel-cache'
import type { ConversationPriority } from '@/lib/shared/conversation/types'
import type { Channel } from '@/lib/shared/channels'
import { isFieldSort, type InboxOrder } from '@/lib/shared/conversation/field-sort'
import {
  explicitConversationSort,
  type ConversationViewListParams,
} from '@/lib/shared/conversation/views'

export const conversationInboxQueries = {
  /** The conversation list for a scope + status/priority/search refinement,
   *  optionally narrowed to one company. The base key stays byte-identical to
   *  the unfiltered inline key (so the loader's SSR prefetch still hydrates);
   *  a company appends to it, staying under the agentConversations() prefix so
   *  SSE invalidations keep matching. */
  conversationList: (
    nav: InboxNavItem,
    status: StatusFilter,
    priority: ConversationPriority | 'all',
    search: string,
    companyId?: CompanyId,
    // The active sort (default 'recent') and, for a custom view, its
    // pre-translated rule set. Both leave the base key byte-identical when
    // absent/default, so the loader's SSR prefetch keeps hydrating existing
    // scopes and the key-parity test still passes.
    sort?: InboxOrder,
    customParams?: ConversationViewListParams,
    // Quackback AI view sub-filter (Resolved / Escalated / Pending); only set on the
    // 'quinn' scope, so it leaves every other scope's key byte-identical.
    aiBucket?: AiBucket,
    channel?: Channel
  ) => {
    const baseKey = conversationKeys.agentConversationList(
      inboxNavKey(nav),
      status,
      priority,
      search
    )
    // Append the non-default sort then the company (fixed order) — both stay
    // under the agentConversations() prefix SSE invalidations target. Which
    // sort is the default depends on the search term, mirroring buildListParams
    // so the key and the params it encodes never disagree.
    const key = [...baseKey]
    const pinnedSort = isFieldSort(sort) ? sort : explicitConversationSort(sort, !!search)
    if (pinnedSort) key.push(`sort:${pinnedSort}`)
    if (companyId) key.push(companyId)
    if (aiBucket) key.push(`ai:${aiBucket}`)
    if (channel) key.push(`channel:${channel}`)
    // A custom view's rules are part of what the list shows, so editing the
    // view must change the key and refetch. hashKey orders object fields, so
    // the same rules always give the same key.
    if (customParams) key.push(`rules:${hashKey([customParams])}`)
    return queryOptions({
      queryKey: key,
      queryFn: () =>
        listConversationsFn({
          data: buildListParams(
            nav,
            status,
            priority,
            search,
            companyId,
            sort,
            customParams,
            aiBucket,
            channel
          ),
        }),
    })
  },

  /** Shared saved views with the caller's pin state (drives the nav Views group). */
  views: () =>
    queryOptions({
      queryKey: conversationKeys.agentViews(),
      queryFn: () => listConversationViewsFn(),
      staleTime: 60_000,
    }),

  /** A single conversation's thread (conversation DTO + first page of
   *  messages). The same request loads the reads beside the thread whose
   *  caches are empty or stale and seeds each one's own query (see
   *  conversation-panel-cache.ts); they stay out of the thread's cache entry. */
  thread: (conversationId: ConversationId) =>
    queryOptions({
      queryKey: conversationKeys.agentThread(conversationId),
      queryFn: async ({ client }) => {
        const panels = conversationPanelsToLoad(client, conversationId)
        const { panels: loaded, ...thread } = await getConversationFn({
          data: { conversationId, ...(panels.length > 0 ? { panels } : {}) },
        })
        if (loaded) {
          seedConversationPanels(
            client,
            conversationId,
            thread.conversation.visitor.principalId,
            loaded
          )
        }
        return thread
      },
      // A NotFound conversation (deleted, or outside the viewer's scope) is
      // final, so the not-found pane shows at once.
      retry: retryUnlessNotFound,
    }),

  /** Labels + per-tag open-conversation counts (drives the nav Tags group). */
  tagCounts: () =>
    queryOptions({
      queryKey: conversationKeys.agentTagCounts(),
      queryFn: () => fetchConversationTagsWithCountsFn(),
      staleTime: 60_000,
    }),

  /** Conversation counts per Quackback AI inbox bucket (drives the Quackback AI sub-filter badges). */
  assistantCounts: () =>
    queryOptions({
      queryKey: ['admin', 'inbox', 'assistant-counts'] as const,
      queryFn: () => fetchAssistantInboxCountsFn(),
      staleTime: 30_000,
    }),

  /** Segments + per-segment open-conversation counts (drives the nav Segments group). */
  segmentCounts: () =>
    queryOptions({
      queryKey: conversationKeys.agentSegmentCounts(),
      queryFn: () => fetchInboxSegmentsWithCountsFn(),
      staleTime: 60_000,
    }),
}
