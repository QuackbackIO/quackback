/**
 * Pure reducers mapping conversation stream events (and local mutations) onto
 * the thread query caches. Every surface routes its cache writes through here
 * so the semantics — dedupe by id, viewer-relative merge on message_updated,
 * read-watermark routing by side — stay identical across admin, portal, and
 * widget. No React or query-client imports: everything is unit-testable
 * directly (events-reducer.test.ts).
 */
import type { ConversationId, ConversationMessageId, TicketId } from '@quackback/ids'
import {
  asAgentMessage,
  type AgentConversationMessageDTO,
  type ConversationDTO,
  type ConversationMessageDTO,
  type ConversationStatus,
  type ConversationStreamEvent,
  type MessageReactionCount,
} from '@/lib/shared/conversation/types'

// Re-exported for existing callers (`asAgentMessage` used to be defined here);
// its canonical home is lib/shared/conversation/types.ts now, so
// `lib/client/*` query factories — which must not import from `components/`
// — can reach it too (see queries/inbox.ts's `ticketThread`).
export { asAgentMessage }

/** The agent thread cache: messages are AgentConversationMessageDTO (reactions + flag). */
export interface AgentThreadCache {
  conversation: ConversationDTO
  messages: AgentConversationMessageDTO[]
  hasMore?: boolean
}

/** The visitor thread cache (portal + widget): base DTOs plus the thread-level
 *  fields the visitor stream updates (read watermark, status, CSAT). */
export interface VisitorThreadCache {
  messages: ConversationMessageDTO[]
  hasMore: boolean
  agentLastReadAt: string | null
  /** The visitor's own read watermark: a thread already read through its
   *  newest agent reply needs no new read write when reopened. */
  visitorLastReadAt: string | null
  status: ConversationStatus | null
  csatRating: number | null
}

/** One older page of messages (keyset backfill). */
interface MessagePage {
  messages: ConversationMessageDTO[]
  hasMore: boolean
}

/** Apply an incoming message_updated to a cached message: take its reaction
 *  counts but keep OUR own hasReacted and OUR own flag — both are viewer-relative
 *  (reactions per-user, flags per-agent), so the broadcaster's values are not
 *  ours to apply. */
export function mergeAgentMessage(
  local: AgentConversationMessageDTO,
  incoming: AgentConversationMessageDTO
): AgentConversationMessageDTO {
  const localReacted = new Set(local.reactions.filter((r) => r.hasReacted).map((r) => r.emoji))
  return {
    ...incoming,
    reactions: incoming.reactions.map((r) => ({ ...r, hasReacted: localReacted.has(r.emoji) })),
    flaggedAt: local.flaggedAt,
  }
}

/** Optimistically toggle the caller's reaction with `emoji` on a message,
 *  attributing it to `myName` so the chip's hover tooltip is right immediately
 *  (the mutation's onSuccess then reconciles to the server's canonical list). */
export function toggleReactionLocal(
  m: AgentConversationMessageDTO,
  emoji: string,
  hadReacted: boolean,
  myName: string
): AgentConversationMessageDTO {
  let reactions: MessageReactionCount[]
  if (hadReacted) {
    reactions = m.reactions
      .map((r) =>
        r.emoji === emoji
          ? {
              ...r,
              count: r.count - 1,
              hasReacted: false,
              reactors: (r.reactors ?? []).filter((n) => n !== myName),
            }
          : r
      )
      .filter((r) => r.count > 0)
  } else if (m.reactions.some((r) => r.emoji === emoji)) {
    reactions = m.reactions.map((r) =>
      r.emoji === emoji
        ? { ...r, count: r.count + 1, hasReacted: true, reactors: [...(r.reactors ?? []), myName] }
        : r
    )
  } else {
    reactions = [...m.reactions, { emoji, count: 1, hasReacted: true, reactors: [myName] }]
  }
  return { ...m, reactions }
}

/** Whether an inbox-stream event changes the conversation LIST's ordering /
 *  preview / unread badge: new + deleted messages, conversation updates, and an
 *  AGENT read move (mark-unread). typing, visitor-read ("Seen"), and
 *  message_updated (reaction/flag) only touch the open thread. A new message
 *  whose write also sent the conversation's update leaves the list to that
 *  event, so one write refreshes the list once, whichever event lands first
 *  (companionRefreshFallback refreshes it should that event be lost).
 *
 *  Also covers the ticket-side events (unified inbox §3.2, M3), which share
 *  this one predicate rather than a parallel `eventChangesInboxItemList` since
 *  the unified list is one query either way: `ticket_message` and
 *  `ticket_updated` always refresh (new reply / any property change), and
 *  `ticket_read` only for the assignee (`side: 'agent'`) watermark — a
 *  requester marking their own copy read never moves the agent-facing unread
 *  count (mirrors the conversation `read`/`side` rule above exactly). */
export function agentEventChangesInboxList(evt: ConversationStreamEvent): boolean {
  if (evt.kind === 'ticket_read') return evt.side === 'agent'
  // A body edit can change the row's preview, which ticket rows derive from
  // their messages.
  if (
    evt.kind === 'ticket_message' ||
    evt.kind === 'ticket_message_updated' ||
    evt.kind === 'ticket_updated'
  )
    return true
  if (evt.kind === 'message' && evt.conversationUpdated) return false
  return (
    (evt.kind !== 'read' && evt.kind !== 'typing' && evt.kind !== 'message_updated') ||
    (evt.kind === 'read' && evt.side === 'agent')
  )
}

/** A new message whose write also sent its conversation's `conversation` event
 *  leaves the list refresh to that companion (agentEventChangesInboxList). The
 *  two are published separately and a lost event is never replayed, so the
 *  returned handler, given every inbox event, refreshes the list anyway once
 *  `waitMs` passes without the companion. The write publishes the companion
 *  first and stamps its `lastMessageAt` with the message's `createdAt`, so an
 *  earlier event counts only when it carries that stamp: another update just
 *  before the message may have refreshed the list before the message was
 *  written. Any update after the message refreshes a list that has it. */
export function companionRefreshFallback(refresh: () => void, waitMs = 1500) {
  const waiting = new Map<string, ReturnType<typeof setTimeout>>()
  const companions = new Map<string, { at: number; lastMessageAt: string }>()
  return (evt: ConversationStreamEvent): void => {
    const now = Date.now()
    for (const [id, seen] of companions) if (now - seen.at >= waitMs) companions.delete(id)
    if (evt.kind === 'conversation') {
      const id = evt.conversation.id
      clearTimeout(waiting.get(id))
      waiting.delete(id)
      companions.set(id, { at: now, lastMessageAt: evt.conversation.lastMessageAt })
      return
    }
    if (evt.kind !== 'message' || !evt.conversationUpdated) return
    const id = evt.conversationId
    if (waiting.has(id)) return
    if (companions.get(id)?.lastMessageAt === evt.message.createdAt) return
    waiting.set(
      id,
      setTimeout(() => {
        waiting.delete(id)
        refresh()
      }, waitMs)
    )
  }
}

/** Whether an inbox-stream event moves the nav-badge counts (mine/unassigned/
 *  tickets-by-type): only a property change on the item itself — assignment,
 *  status, team, or ticket type/stage. A new message, a reaction/flag, typing,
 *  or a read-watermark move never changes who a conversation/ticket is
 *  assigned to or its status, so those don't move a count — unlike
 *  `agentEventChangesInboxList` above, which also cares about ordering/preview
 *  and so is true for new messages too. Kept as its own predicate (rather than
 *  reusing that one) precisely because the two diverge on message events. */
export function agentEventChangesInboxCounts(evt: ConversationStreamEvent): boolean {
  return evt.kind === 'conversation' || evt.kind === 'ticket_updated'
}

/** Apply one inbox-stream event to the open agent thread's cache. Events for
 *  other conversations (the inbox stream is multiplexed) and typing return
 *  prev untouched. */
export function applyAgentThreadEvent(
  prev: AgentThreadCache | undefined,
  evt: ConversationStreamEvent,
  conversationId: ConversationId
): AgentThreadCache | undefined {
  if (!prev) return prev
  switch (evt.kind) {
    case 'message':
      if (evt.conversationId !== conversationId) return prev
      if (prev.messages.some((m) => m.id === evt.message.id)) return prev
      return { ...prev, messages: [...prev.messages, asAgentMessage(evt.message)] }
    case 'read': {
      if (evt.conversationId !== conversationId) return prev
      // Advance the read watermark for the relevant side: visitor → the agent's
      // "Seen" updates live; agent → the unread divider repositions (e.g. when
      // another agent marks the thread unread). An unchanged watermark returns
      // prev untouched so subscribers skip a no-op render.
      const field = evt.side === 'visitor' ? 'visitorLastReadAt' : 'agentLastReadAt'
      if (prev.conversation[field] === evt.at) return prev
      return { ...prev, conversation: { ...prev.conversation, [field]: evt.at } }
    }
    case 'message_updated':
      // A reaction or flag changed on an existing message — patch it in place,
      // preserving OUR own hasReacted (the broadcast carries the actor's view).
      // A message outside the loaded page returns prev untouched.
      if (evt.conversationId !== conversationId) return prev
      if (!prev.messages.some((m) => m.id === evt.message.id)) return prev
      return {
        ...prev,
        messages: prev.messages.map((m) =>
          m.id === evt.message.id ? mergeAgentMessage(m, evt.message) : m
        ),
      }
    case 'message_deleted':
      if (!('conversationId' in evt) || evt.conversationId !== conversationId) return prev
      return { ...prev, messages: prev.messages.filter((m) => m.id !== evt.messageId) }
    case 'conversation':
      // Keep the open thread in sync with changes another agent made. The agent
      // DTO carries fresh tags too, so a foreign label change propagates here —
      // tag mutations have no dedicated broadcast, so they ride on the next
      // conversation event. Adopting it wholesale can briefly overwrite a tag
      // THIS client just applied locally if a foreign metadata event interleaves;
      // we accept that narrow, self-healing race rather than leave other agents'
      // labels invisible until reload (reliable sync would need a tag broadcast).
      return evt.conversation.id === conversationId
        ? { ...prev, conversation: evt.conversation }
        : prev
    default:
      return prev
  }
}

// Keep the prompt answered even after removing its reply from the cache.
// A later stream echo or send response must not put the deleted score back.
export function markSurveyAnswered(prev: VisitorThreadCache | undefined, promptId: string) {
  if (!prev?.messages.some((m) => m.id === promptId && m.block?.kind === 'csat')) return prev
  return {
    ...prev,
    messages: prev.messages
      .filter((m) => m.blockReply?.kind !== 'csat' || m.blockReply.inReplyToMessageId !== promptId)
      .map((m) => (m.id === promptId ? { ...m, surveyAnswered: true as const } : m)),
  }
}

function isRemovedRating(prev: VisitorThreadCache, message: ConversationMessageDTO) {
  const reply = message.blockReply
  return (
    reply?.kind === 'csat' &&
    prev.messages.some((m) => m.id === reply.inReplyToMessageId && m.surveyAnswered)
  )
}

/** Apply one per-conversation stream event to the visitor thread's cache. The
 *  stream is scoped to a single conversation, so message events carry no id
 *  filter; agent-only message_updated never reaches this stream and is ignored.
 *  A customer-visible body edit arrives as message_edited. */
export function applyVisitorThreadEvent(
  prev: VisitorThreadCache | undefined,
  evt: ConversationStreamEvent,
  conversationId: ConversationId
): VisitorThreadCache | undefined {
  if (!prev) return prev
  switch (evt.kind) {
    case 'message':
      if (prev.messages.some((m) => m.id === evt.message.id) || isRemovedRating(prev, evt.message))
        return prev
      return { ...prev, messages: [...prev.messages, evt.message] }
    case 'read': {
      const field = evt.side === 'visitor' ? 'visitorLastReadAt' : 'agentLastReadAt'
      return prev[field] === evt.at ? prev : { ...prev, [field]: evt.at }
    }
    case 'message_deleted': {
      const reply = prev.messages.find((m) => m.id === evt.messageId)?.blockReply
      const next = { ...prev, messages: prev.messages.filter((m) => m.id !== evt.messageId) }
      if (reply?.kind !== 'csat') return next
      // A legacy thread may contain a second public answer. Keep it visible.
      if (
        next.messages.some(
          (m) =>
            m.blockReply?.kind === 'csat' &&
            m.blockReply.inReplyToMessageId === reply.inReplyToMessageId
        )
      )
        return next
      return markSurveyAnswered(next, reply.inReplyToMessageId)
    }
    case 'message_edited': {
      // A customer-visible body edit. A message outside the loaded page stays
      // untouched — don't append an edit as if it were a new message.
      if (!prev.messages.some((m) => m.id === evt.message.id)) return prev
      return {
        ...prev,
        messages: prev.messages.map((m) =>
          m.id === evt.message.id
            ? {
                ...m,
                content: evt.message.content,
                contentJson: evt.message.contentJson,
                attachments: evt.message.attachments,
                editedAt: evt.message.editedAt ?? null,
              }
            : m
        ),
      }
    }
    case 'conversation':
      return evt.conversation.id === conversationId
        ? { ...prev, status: evt.conversation.status, csatRating: evt.conversation.csatRating }
        : prev
    default:
      return prev
  }
}

/** Merge our own freshly-sent agent message into the thread cache (dedupe by
 *  id — the SSE echo may land first) and adopt the returned conversation. */
export function appendSentAgentMessage(
  prev: AgentThreadCache | undefined,
  res: { conversation: ConversationDTO; message: ConversationMessageDTO }
): AgentThreadCache | undefined {
  return prev && !prev.messages.some((m) => m.id === res.message.id)
    ? {
        ...prev,
        conversation: res.conversation,
        messages: [...prev.messages, asAgentMessage(res.message)],
      }
    : prev
}

/** Merge the visitor's own freshly-sent message: initialize the cache when the
 *  send just created the conversation, otherwise append (deduped) and adopt the
 *  server's status so a reply that reopens a closed thread clears the
 *  "closed / reply to reopen" hint (and its CSAT prompt) immediately. */
export function appendSentVisitorMessage(
  prev: VisitorThreadCache | undefined,
  res: { conversation: { status: ConversationStatus }; message: ConversationMessageDTO }
): VisitorThreadCache {
  if (!prev) {
    return {
      messages: [res.message],
      hasMore: false,
      agentLastReadAt: null,
      visitorLastReadAt: null,
      status: res.conversation.status,
      csatRating: null,
    }
  }
  if (isRemovedRating(prev, res.message)) return prev
  return {
    ...prev,
    status: res.conversation.status,
    messages: prev.messages.some((m) => m.id === res.message.id)
      ? prev.messages
      : [...prev.messages, res.message],
  }
}

/** Prepend an older page (keyset backfill) onto a thread cache, keeping only
 *  unknown ids so an overlapping page can't duplicate rows. `mapMessage`
 *  coerces rows for caches with a richer message type. */
function prependOlder<T extends ConversationMessageDTO, C extends { messages: T[] }>(
  prev: C,
  page: MessagePage,
  mapMessage?: (m: ConversationMessageDTO) => T
): C & { hasMore: boolean } {
  const known = new Set(prev.messages.map((m) => m.id))
  const unknown = page.messages.filter((m) => !known.has(m.id))
  const older = mapMessage ? unknown.map(mapMessage) : (unknown as T[])
  return { ...prev, messages: [...older, ...prev.messages], hasMore: page.hasMore }
}

/** Prepend an older agent page, coercing rows to the agent DTO. */
export function prependOlderAgentMessages(
  prev: AgentThreadCache | undefined,
  page: MessagePage
): AgentThreadCache | undefined {
  return prev ? prependOlder(prev, page, asAgentMessage) : prev
}

/** Prepend an older visitor page, deduped like the agent side. */
export function prependOlderVisitorMessages(
  prev: VisitorThreadCache | undefined,
  page: MessagePage
): VisitorThreadCache | undefined {
  return prev ? prependOlder(prev, page) : prev
}

/** Patch one message in a thread cache (optimistic updates + server
 *  reconciliation for reactions and flags) — generic over the cache shape,
 *  following `prependOlder<T,C>`'s pattern. */
function updateThreadMessage<C extends { messages: AgentConversationMessageDTO[] }>(
  prev: C | undefined,
  messageId: ConversationMessageId,
  update: (m: AgentConversationMessageDTO) => AgentConversationMessageDTO
): C | undefined {
  if (!prev) return prev
  return { ...prev, messages: prev.messages.map((m) => (m.id === messageId ? update(m) : m)) }
}

/** Drop one message from a thread cache (after a delete) — generic, mirrors
 *  `updateThreadMessage`. */
function removeThreadMessage<C extends { messages: AgentConversationMessageDTO[] }>(
  prev: C | undefined,
  messageId: ConversationMessageId
): C | undefined {
  if (!prev) return prev
  return { ...prev, messages: prev.messages.filter((m) => m.id !== messageId) }
}

/** Patch one message in the agent thread cache. */
export function updateAgentThreadMessage(
  prev: AgentThreadCache | undefined,
  messageId: ConversationMessageId,
  update: (m: AgentConversationMessageDTO) => AgentConversationMessageDTO
): AgentThreadCache | undefined {
  return updateThreadMessage(prev, messageId, update)
}

/** Drop one message from the agent thread cache (after a delete). */
export function removeAgentThreadMessage(
  prev: AgentThreadCache | undefined,
  messageId: ConversationMessageId
): AgentThreadCache | undefined {
  return removeThreadMessage(prev, messageId)
}

// ---------------------------------------------------------------------------
// Ticket thread (unified inbox §3.2, M3)
// ---------------------------------------------------------------------------

/** The ticket thread cache (unified inbox §2.5, M4): messages are
 *  AgentConversationMessageDTO too, same as the conversation cache — a ticket
 *  message now carries reactions/flags (the M4 fold gave it the same message-
 *  level actions a conversation message has). No `conversation`-shaped field
 *  to patch, though: a ticket's properties (status, assignee, priority...)
 *  live in the separate `inboxQueries.ticketDetail`/`ticketQueries.list`
 *  caches, not this one — so `applyTicketThreadEvent` only ever has a
 *  `ticket_message` to react to (`ticket_updated`/`ticket_read` have nothing
 *  here to patch). */
export interface TicketThreadCache {
  messages: AgentConversationMessageDTO[]
  hasMore: boolean
}

/** Apply one ticket-stream event to an open ticket thread's cache. Events for
 *  other tickets (the inbox stream is multiplexed, and a ticket's own stream
 *  only ever carries its own events anyway) and any kind other than
 *  `ticket_message` / `ticket_message_updated` / `message_deleted` return prev untouched —
 *  `ticket_updated`/`ticket_read` have nothing in this cache to patch (see the
 *  type doc above). Ticket-parented reactions/flags don't broadcast yet (see
 *  message.actions.ts). Body and delivery updates keep the viewer's own reaction state. */
export function applyTicketThreadEvent(
  prev: TicketThreadCache | undefined,
  evt: ConversationStreamEvent,
  ticketId: TicketId
): TicketThreadCache | undefined {
  if (!prev) return prev
  if (evt.kind === 'message_deleted' && 'ticketId' in evt && evt.ticketId === ticketId) {
    return removeThreadMessage(prev, evt.messageId)
  }
  if (evt.kind === 'ticket_message_updated') {
    if (evt.ticketId !== ticketId) return prev
    return updateThreadMessage(prev, evt.message.id, (m) => ({
      ...m,
      content: evt.message.content,
      contentJson: evt.message.contentJson,
      attachments: evt.message.attachments,
      editedAt: evt.message.editedAt ?? null,
      channelDelivery: evt.message.channelDelivery ?? m.channelDelivery,
      // An edit replaces the sent text, so any pre-translation original is gone.
      translatedFrom: evt.message.editedAt ? null : m.translatedFrom,
    }))
  }
  if (evt.kind !== 'ticket_message') return prev
  if (evt.ticketId !== ticketId) return prev
  if (prev.messages.some((m) => m.id === evt.message.id)) return prev
  return { ...prev, messages: [...prev.messages, asAgentMessage(evt.message)] }
}

/** Merge our own freshly-sent ticket message into the thread cache (dedupe by
 *  id — the SSE echo may land first). Mirrors `appendSentAgentMessage` minus
 *  the conversation-adoption step this cache has no field for. */
export function appendSentTicketMessage(
  prev: TicketThreadCache | undefined,
  res: { message: ConversationMessageDTO }
): TicketThreadCache | undefined {
  return prev && !prev.messages.some((m) => m.id === res.message.id)
    ? { ...prev, messages: [...prev.messages, asAgentMessage(res.message)] }
    : prev
}

/** Prepend an older ticket page, coercing rows to the agent DTO (mirrors
 *  `prependOlderAgentMessages`). */
export function prependOlderTicketMessages(
  prev: TicketThreadCache | undefined,
  page: MessagePage
): TicketThreadCache | undefined {
  return prev ? prependOlder(prev, page, asAgentMessage) : prev
}

/** Patch one message in the ticket thread cache (optimistic updates + server
 *  reconciliation for reactions and flags — mirrors `updateAgentThreadMessage`). */
export function updateTicketThreadMessage(
  prev: TicketThreadCache | undefined,
  messageId: ConversationMessageId,
  update: (m: AgentConversationMessageDTO) => AgentConversationMessageDTO
): TicketThreadCache | undefined {
  return updateThreadMessage(prev, messageId, update)
}

/** Drop one message from the ticket thread cache (after a delete). */
export function removeTicketThreadMessage(
  prev: TicketThreadCache | undefined,
  messageId: ConversationMessageId
): TicketThreadCache | undefined {
  return removeThreadMessage(prev, messageId)
}
