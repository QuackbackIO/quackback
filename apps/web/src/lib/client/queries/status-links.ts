/**
 * Support conversations linked to a status incident: the inbox sidebar's
 * panel, the incident page's list, and the writes on them. Kept apart from
 * `queries/status.ts` so the inbox loads only these stubs. The keys sit under
 * the status incidents key, so every incident write refreshes them.
 */
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query'
import type { ConversationId } from '@quackback/ids'
import {
  getConversationIncidentLinkFn,
  linkConversationToIncidentFn,
  listIncidentLinksFn,
  retryLinkedRepliesFn,
  searchLinkableIncidentsFn,
  setLinkedReplyFn,
  unlinkConversationFromIncidentFn,
} from '@/lib/server/functions/status-conversation-links'

const root = ['status', 'incidents', 'conversation-links'] as const

export const statusLinkKeys = {
  all: root,
  conversation: (conversationId: string) => [...root, 'conversation', conversationId] as const,
  search: (query: string) => [...root, 'search', query] as const,
  incident: (targetId: string) => [...root, 'incident', targetId] as const,
}

export type ConversationIncidentLink = NonNullable<
  Awaited<ReturnType<typeof getConversationIncidentLinkFn>>
>
export type LinkTargetSummary = ConversationIncidentLink['target']
export type LinkableIncident = Awaited<ReturnType<typeof searchLinkableIncidentsFn>>[number]
export type IncidentLinks = NonNullable<Awaited<ReturnType<typeof listIncidentLinksFn>>>
export type IncidentLinkedConversation = IncidentLinks['conversations'][number]

/**
 * How often to read the list again while replies are on their way: every few
 * seconds once the incident resolved, slowly while a recovered Not posted
 * incident waits out its resume window, and never otherwise (an incident that
 * ended any other way sends nothing).
 */
function pollEvery(links: IncidentLinks | null | undefined): number | false {
  const end = links?.target.end
  if (end !== 'resolved' && end !== 'recovered') return false
  const waiting = links!.conversations.some(
    (c) => c.replyState === 'pending' || c.replyState === 'sending'
  )
  if (!waiting) return false
  return end === 'resolved' ? 3_000 : 30_000
}

export const statusLinkQueries = {
  conversation: (conversationId: ConversationId) =>
    queryOptions({
      queryKey: statusLinkKeys.conversation(conversationId),
      queryFn: () => getConversationIncidentLinkFn({ data: { conversationId } }),
      staleTime: 30_000,
    }),

  search: (query: string) =>
    queryOptions({
      queryKey: statusLinkKeys.search(query),
      queryFn: () => searchLinkableIncidentsFn({ data: { query } }),
      staleTime: 15_000,
    }),

  /** Polls while the replies are going out, so the page shows them land. */
  incident: (targetId: string) =>
    queryOptions({
      queryKey: statusLinkKeys.incident(targetId),
      queryFn: () => listIncidentLinksFn({ data: { targetId } }),
      staleTime: 15_000,
      refetchInterval: (query) => pollEvery(query.state.data),
    }),
}

function useInvalidateLinks() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries({ queryKey: statusLinkKeys.all })
}

export function useLinkConversationToIncident() {
  const invalidate = useInvalidateLinks()
  return useMutation({
    mutationFn: (data: { conversationId: string; targetId: string }) =>
      linkConversationToIncidentFn({ data }),
    onSettled: invalidate,
  })
}

export function useUnlinkConversationFromIncident() {
  const invalidate = useInvalidateLinks()
  return useMutation({
    mutationFn: (linkId: string) => unlinkConversationFromIncidentFn({ data: { linkId } }),
    onSettled: invalidate,
  })
}

export function useSetLinkedReply() {
  const invalidate = useInvalidateLinks()
  return useMutation({
    mutationFn: (data: { targetId: string; body: string }) => setLinkedReplyFn({ data }),
    onSettled: invalidate,
  })
}

export function useRetryLinkedReplies() {
  const invalidate = useInvalidateLinks()
  return useMutation({
    mutationFn: (targetId: string) => retryLinkedRepliesFn({ data: { targetId } }),
    onSettled: invalidate,
  })
}
