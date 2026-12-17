/**
 * Ticket thread messages (support platform §4.2). A `customer` ticket is a
 * repliable two-way thread that reuses the polymorphic conversation_messages
 * table (a row with `ticket_id` set instead of `conversation_id`, since 0151).
 *
 * CONVERGENCE (scratchpad/convergence-design.md). A customer ticket and the
 * conversation it was created from are ONE thread. Phase 0 made the READ path
 * the pair union (`listTicketMessages` delegates to pair-thread.service.ts,
 * merging legacy ticket-parented rows with the linked conversation's
 * messages). Phase 1a — THIS module — converges the WRITE path at the
 * `insertTicketMessage` choke point. The three-path contract (mechanics
 * appendix "Write (Phase 1)"):
 *
 *   1. `insertTicketMessage` (agent reply, requester reply):
 *      - `isInternal` → stays `ticket_id`-parented; `addTicketNote` never
 *        redirects. A note whose author ASKS to share it
 *        (`shareWithConversation`, off by default) additionally carries a COPY
 *        onto each conversation the ticket links to as PROVENANCE —
 *        `crossPostTicketNote` in ticket-conversation-link.service.ts, which
 *        owns the pair exclusion and the loop stamp. A copy, never a
 *        re-parent: the note's home is still the ticket thread.
 *      - a CUSTOMER ticket with a linked conversation (resolved via
 *        `ticket_conversations`, ticket_type='customer') → the write lands on
 *        the CONVERSATION (`conversation_id`), running the FULL conversation
 *        write pipeline — not a bare row insert. The redirect delegates to the
 *        conversation domain's own send functions (`sendVisitorMessage` /
 *        `sendAgentMessage`, conversation.service.ts), which own
 *        `lastMessageAt`/`lastMessagePreview`, `waitingSince`, the read
 *        stamps, `emitMessageCreated` (so sla.event-hooks.ts settles FRT/NRT
 *        and resumes/re-arms on visitor messages), `publishConversationEvent`
 *        realtime, and notification dispatch. conversation.service.ts imports
 *        nothing from the tickets domain, so this delegation creates no cycle.
 *      - anything else (back-office/tracker, or a standalone customer ticket
 *        with no linked conversation — the pre-1b legacy case) → `ticket_id`
 *        as before.
 *   2. `postTicketStatusEvent` (ticket.service.ts, customer-visible stage
 *      system messages) — re-parents to the conversation on linked pairs;
 *      stays ticket-parented elsewhere.
 *   3. `emitTicketSystemMessage` (team-only internal system notes) — STAYS
 *      ticket-parented by definition; untouched by the redirect.
 *
 * Redirect invariants (all three hold whichever parent the row lands on):
 * `tickets.updatedAt` is still bumped (listMyTickets orders by it), the
 * realtime `ticket_message` still publishes on the team-only ticket channel
 * (dual-publish — the conversation channel copy is the delegate's), and the
 * ticket's `firstResponseAt` is worked out from the pair's message rows
 * (ticket-first-response.ts): a ticket-parented write recomputes it in its own
 * transaction, and a redirected write leaves it to the ticket-first-response
 * reaction to the conversation's `message.created`. The caller-side `ticket.replied`
 * emission (sendTicketMessage / appendRequesterReply) fires alongside the
 * delegate's `message.created` — the notification matrix's watcher fan-out.
 *
 * PHASE 1a/1b BOUNDARY: the redirect only governs writes on already-linked
 * pairs. Phase 1b (createTicketCore's `withBackingConversation` intake path)
 * creates the backing conversation + link in the intake transaction itself
 * and writes the opening message through this module, riding the same
 * redirect — nothing in this module changes for it.
 *
 * PHASE 3 — WATERMARK STATE: the pair's unread truth is the CONVERSATION's
 * two watermarks (`conversations.agent_last_read_at` /
 * `visitor_last_read_at`), which the redirected write pipeline already
 * maintains natively (an agent reply stamps the agent side, a requester
 * reply arms `waitingSince`). The legacy `tickets.*_last_read_at` columns are
 * legacy-read only for customer tickets — nothing writes them for a linked
 * pair anymore (mark-read delegates to the conversation's mark-read;
 * mark-unread from a legacy ticket-parented anchor moves the conversation's
 * agent watermark) — and stay live only for threads that kept their own
 * ticket-scoped messages (back-office/tracker, standalone customer).
 */
import {
  db,
  conversationMessages,
  tickets,
  eq,
  type Ticket,
  type ConversationSystemEventKind,
  type ConversationMessageMetadata,
} from '@/lib/server/db'
import type { TicketId, PrincipalId, ConversationId } from '@quackback/ids'
import type { Executor } from '@/lib/server/domains/principals/principal.factory'
import type { ConversationAttachment, TiptapContent } from '@/lib/shared/db-types'
import type {
  ConversationMessageDTO,
  AgentConversationMessageDTO,
} from '@/lib/shared/conversation/types'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import {
  validateContent,
  richMessageFallbackLabel,
  resolveMessageContent,
  toMessageDTO,
} from '@/lib/server/messages/message-core'
import { resolveAttachments, linkFilesToMessage } from '@/lib/server/domains/files/files.service'
import { loadAuthors, loadAuthorAudiences, fallbackAuthor } from '../principals/principal-display'
// The conversation domain, not this one, owns reaction/flag storage
// (conversationMessageReactions/Flags) — `enrichMessagesForAgent` is already
// generic over any ConversationMessageDTO[] + viewer id, so the agent-view
// ticket read path (listTicketMessagesForAgent, below) reuses it rather than
// re-querying those tables here. Safe to import statically: conversation.query.ts
// has no import edge back into this domain (verified — no cycle).
import { enrichMessagesForAgent } from '../conversation/conversation.query'
import {
  listPairThreadMessages,
  resolvePairConversationId,
  resolvePairTicketIdForConversation,
} from './pair-thread.service'
import { syncConversationMessageMentions } from '../conversation/sync-conversation-mentions'
import { extractMentions } from '@/lib/server/domains/posts/extract-mentions'
import { crossPostTicketNote } from './ticket-conversation-link.service'
import {
  messageCanMoveFirstResponse,
  publishFirstResponseChange,
  recomputeTicketFirstResponse,
} from './ticket-first-response'
import { assertTicketVisible, loadTicketOr404 } from './ticket.service'
import { emitTicketReplied, emitTicketNoteAdded } from './ticket.webhooks'
import { safeSubscribeToTicket } from './ticket-subscription.service'
import { publishTicketEvent } from '@/lib/server/realtime/conversation-channels'
import { can } from '@/lib/server/policy/authorize'
import type { Actor } from '@/lib/server/policy/types'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { PermissionKey } from '@/lib/shared/permissions'
import { ConflictError, ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { ReplyAlreadySentError, claimReply } from '../conversation/reply-receipt'
import { sentTicketReply, ticketReplyReceiptKey } from './ticket-reply-receipt'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'ticket-message' })

/**
 * Insert a team-only, author-less 'system' status event on a ticket thread —
 * the ticket-side counterpart of the conversation domain's `emitSystemMessage`
 * (conversation.service.ts): `senderType: 'system'`, no principal,
 * `metadata.systemEvent` carrying `kind` plus whatever else the caller passes.
 * Always internal — there is no ticket-side customer-facing announcement
 * surface yet (a deliberate gap; see `linkTicketToTracker`'s doc comment in
 * ticket-links.service.ts), so every ticket system event today is team-only.
 *
 * Takes an `exec` Executor (defaulting to `db`) so a caller already inside a
 * `db.transaction` — `linkTicketToTracker`'s link + audit note — can enlist
 * this insert in the same transaction instead of committing it separately.
 * Unlike `emitSystemMessage` this does not publish or swallow errors: the
 * caller decides whether a failure here should be fatal (as it is for the
 * tracker-link transaction) or best-effort.
 *
 * `dedupeKey` makes the insert idempotent for redelivered inbound webhooks:
 * it lands as top-level `metadata.inboundDeliveryKey`, guarded by the partial
 * unique index on (ticket_id, metadata->>'inboundDeliveryKey'), and a
 * conflicting insert is a no-op. Returns whether a row was actually inserted
 * so callers can gate follow-on side effects (the watcher bell) on it —
 * mirroring the email path's emailMessageId idiom.
 */
export async function emitTicketSystemMessage(
  ticketId: TicketId,
  kind: ConversationSystemEventKind,
  body: string,
  opts?: { metadata?: Record<string, unknown>; exec?: Executor; dedupeKey?: string }
): Promise<boolean> {
  const exec = opts?.exec ?? db
  const rows = await exec
    .insert(conversationMessages)
    .values({
      ticketId,
      principalId: null,
      senderType: 'system',
      isInternal: true,
      content: body,
      metadata: {
        systemEvent: { kind, ...opts?.metadata },
        ...(opts?.dedupeKey ? { inboundDeliveryKey: opts.dedupeKey } : {}),
      },
    })
    .onConflictDoNothing()
    .returning({ id: conversationMessages.id })
  return rows.length > 0
}

export interface SendTicketMessageInput {
  ticketId: TicketId
  content: string
  contentJson?: TiptapContent | null
  attachments?: ConversationAttachment[]
  /** Provenance/dedup metadata carried onto the stored row. The reply-by-email
   *  path stamps `{ source: 'email', emailMessageId }` so a redelivered inbound
   *  message is caught by the (metadata->>'emailMessageId') partial unique index
   *  the conversation path already relies on; the portal reply path omits it. */
  metadata?: Record<string, unknown>
  /** Tracker-only: also post this reply onto every customer ticket the tracker
   *  tracks (each linked ticket's own write path runs, so a paired ticket's
   *  copy lands in its conversation). Off unless asked; ignored on
   *  non-tracker tickets and on a reply that already carries the
   *  `repliedAllFromTicketId` stamp. */
  replyAll?: boolean
  /** The composer's id for this send, repeated when it sends the same draft
   *  again after a failure. Honoured by `sendTicketMessage` only. */
  attemptId?: string
}

/**
 * An internal note, plus the one choice its author makes about where it goes.
 *
 * A note belongs to its ticket and nowhere else unless the author says
 * otherwise: `shareWithConversation` is the per-note ask that carries a COPY
 * back along the ticket's provenance links (`crossPostTicketNote`). Absent or
 * false — the default every caller gets by writing nothing — keeps the note on
 * the ticket thread alone. A back-office thread is mostly the specialist's own
 * working chatter, and the conversation it was spun off from is the customer's
 * record, so the traffic only moves when someone decides it is worth the other
 * team's attention.
 */
export interface AddTicketNoteInput extends SendTicketMessageInput {
  /** Carry a copy of this note onto the conversations the ticket was opened
   *  from. Off unless asked; the pair exclusion and the loop stamp still
   *  govern where an asked-for copy may actually land. */
  shareWithConversation?: boolean
}

function assertCan(actor: Actor, permission: PermissionKey, action: string): void {
  if (!can(actor, permission)) throw new ForbiddenError('FORBIDDEN', `You cannot ${action}`)
}

/** Resolve the acting agent's principal id or refuse — a ticket message always
 *  carries an author (unlike a system event). */
function requireAgentPrincipal(actor: Actor): PrincipalId {
  if (!actor.principalId) throw new ForbiddenError('FORBIDDEN', 'You must be signed in')
  return actor.principalId
}

interface InsertTicketMessageOpts {
  senderType: 'agent' | 'visitor'
  isInternal: boolean
  /** The acting principal's policy actor, threaded through so the Phase 1a
   *  redirect can hand the conversation domain's send functions an actor to
   *  re-authorize (the caller still owns the primary authorization — an agent
   *  reply passed TICKET_REPLY, a requester reply passed ownership). Unused on
   *  the ticket-parented paths. */
  actor: Actor
  /** The ticket row, when the caller already loaded it (the visibility check),
   *  so the write does not read it a second time. */
  ticket?: Ticket
  /** False for an agent-written opening message: the requester learns of the
   *  ticket from its confirmation email, so the pair's conversation does not
   *  also email them "replied to your conversation". */
  notifyCustomer?: boolean
  /** The longest `content` this write stores: the composer's limit unless the
   *  caller is the reply-by-email path, whose bound is its own. */
  maxContentLength?: number
  /** The composer's receipt for this send attempt, claimed with the message.
   *  A second write with the same key throws `ReplyAlreadySentError` and
   *  stores nothing. */
  receiptKey?: string
}

/**
 * Low-level ticket-message write, shared by the agent reply/note paths and the
 * requester reply path. The CALLER owns authorization (agent permission vs
 * requester ownership); this only validates, inserts, and lightly denormalizes.
 *
 * CONVERGENCE PHASE 1a (see the module doc for the full three-path contract):
 * a non-internal write on a CUSTOMER ticket with a linked conversation is
 * redirected to the pair's conversation via `sendViaPairConversation` below —
 * the row lands conversation-parented and the conversation write pipeline owns
 * every side effect from there. Internal notes, back-office/tracker tickets,
 * and standalone customer tickets keep the legacy ticket-parented insert here.
 *
 * Returns the loaded ticket alongside the message so a caller can fire the
 * matching webhook event without a second read; its ref fields (number, type,
 * priority, assignment) are unchanged by the message write.
 */
export async function insertTicketMessage(
  input: SendTicketMessageInput,
  principalId: PrincipalId,
  opts: InsertTicketMessageOpts
): Promise<{ message: ConversationMessageDTO; ticket: Ticket }> {
  // The caller authorized the sender; an agent write may attach any stored
  // file, a requester only files they uploaded.
  const attachments = await resolveAttachments(input.attachments, {
    principalId,
    canAttachAnyFile: opts.senderType === 'agent',
  })
  const safeContentJson = input.contentJson
    ? sanitizeTiptapContent(input.contentJson, {
        // Requester-authored inline images may only reference our own storage.
        restrictImagesToTrustedOrigins: opts.senderType === 'visitor',
      })
    : null
  const fallbackLabel = richMessageFallbackLabel(safeContentJson)
  const content = validateContent(
    resolveMessageContent(input.content, safeContentJson),
    attachments.length > 0 || !!fallbackLabel,
    opts.maxContentLength
  )

  // Validate existence and read the ticket's type and parent before the write.
  const existing = opts.ticket ?? (await loadTicketOr404(input.ticketId))

  // THE PHASE 1a REDIRECT. The internal-note guard comes first (notes stay
  // ticket-scoped whichever parent the pair has), then the pair resolution
  // (resolvePairConversationId is itself customer-link-scoped, so a
  // back-office/tracker ticket or a standalone customer ticket falls through
  // to the legacy ticket-parented insert below).
  if (!opts.isInternal && existing.type === 'customer') {
    const pairConversationId = await resolvePairConversationId(input.ticketId)
    if (pairConversationId) {
      return sendViaPairConversation(input, principalId, opts, existing, pairConversationId, {
        content,
        contentJson: safeContentJson,
        attachments,
      })
    }
  }

  const { row: messageRow, firstResponse } = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(conversationMessages)
      .values({
        ticketId: input.ticketId,
        principalId,
        senderType: opts.senderType,
        content,
        contentJson: safeContentJson,
        isInternal: opts.isInternal,
        attachments: attachments.length > 0 ? attachments : null,
        metadata: input.metadata ?? undefined,
      })
      .returning()
    if (opts.receiptKey) await claimReply(opts.receiptKey, row!.id, tx)
    await linkFilesToMessage(tx, attachments, row!.id)

    await tx.update(tickets).set({ updatedAt: row.createdAt }).where(eq(tickets.id, input.ticketId))
    // Worked out from the rows, so a reply and a requester reply leave it
    // right. Skipped when this message cannot move it: a note, or a message
    // written after a first response already set.
    const canMove = messageCanMoveFirstResponse(existing.firstResponseAt, row, 'added')
    return {
      row,
      firstResponse: canMove ? await recomputeTicketFirstResponse(input.ticketId, tx) : null,
    }
  })

  const author =
    (await loadAuthors([principalId], { preferAccountName: true })).get(principalId) ??
    fallbackAuthor(principalId)
  const message = toMessageDTO(messageRow, author)
  // Realtime signal (unified inbox §3.2, M3): the one low-level write shared
  // by the agent reply, the internal note, AND the requester reply (see
  // sendTicketMessage / addTicketNote / requester.service's replyToMyTicket),
  // so one publish call here covers all three. Safe to publish an internal
  // note on both the ticket + inbox channels unstripped — both audiences are
  // team-member-only in this phase (routes/api/chat/stream.ts's `ticketId`
  // scope gate), unlike the conversation domain's visitor-facing channel.
  // No envelope: `existing` was read before this write, and the ticket may
  // have moved since. The publish reads its owner at send time.
  publishTicketEvent(input.ticketId, { kind: 'ticket_message', ticketId: input.ticketId, message })
  // The ticket as the write left it, so a caller's webhook carries the new
  // edit time and first response.
  const ticket: Ticket = {
    ...existing,
    updatedAt: messageRow.createdAt,
    firstResponseAt: firstResponse ? firstResponse.firstResponseAt : existing.firstResponseAt,
  }
  if (firstResponse) publishFirstResponseChange(ticket)
  return { message, ticket }
}

/**
 * The Phase 1a redirect itself (the module doc carries the three-path
 * contract): land a customer-visible ticket-thread write on the pair's
 * conversation by DELEGATING to the conversation domain's own send functions —
 * `sendVisitorMessage` for a requester reply, `sendAgentMessage` for an agent
 * reply (conversation.service.ts; dynamically imported, the same precedent
 * ticket-conversation-link.service.ts sets for emitSystemMessage). This is
 * deliberately not a parent-id swap: the delegate runs the FULL conversation
 * write pipeline — `lastMessageAt`/`lastMessagePreview`, `waitingSince`
 * (a requester reply arms the NRT clock; an agent reply stops it), the read
 * stamps and status transitions, `emitMessageCreated` (sla.event-hooks.ts's
 * FRT/NRT settle/resume/re-arm rides it), the conversation-channel realtime,
 * and the notification dispatch (presence-gated requester email on an agent
 * reply — the matrix keeps it alongside the ticket-side email, no cross-channel
 * dedupe in v1). The already-validated/sanitized write inputs are threaded
 * through; the delegates' own validation passes are idempotent over them.
 *
 * Redirect invariants the delegate does NOT own (they're ticket-side):
 * `tickets.updatedAt` keeps being bumped (listMyTickets orders by it), and the
 * `ticket_message` realtime is dual-published on the team-only ticket channel
 * so agent ticket-thread views update live (the conversation-channel publish
 * is the delegate's). The ticket's `firstResponseAt` is not written here: the
 * ticket-first-response reaction to the delegate's `message.created` works it
 * out from the pair's rows, a few seconds after the reply.
 */
async function sendViaPairConversation(
  input: SendTicketMessageInput,
  principalId: PrincipalId,
  opts: InsertTicketMessageOpts,
  ticket: Ticket,
  conversationId: ConversationId,
  prepared: {
    content: string
    contentJson: TiptapContent | null
    attachments: ConversationAttachment[]
  }
): Promise<{ message: ConversationMessageDTO; ticket: Ticket }> {
  const { sendVisitorMessage, sendAgentMessage } =
    await import('@/lib/server/domains/conversation/conversation.service')
  // The conversation send publishes the public name on the visitor channel.
  // The ticket channel is team-only, so that copy uses the account name.
  const views = (await loadAuthorAudiences([principalId])).get(principalId)
  const publicAuthor = views?.publicAuthor ?? fallbackAuthor(principalId)
  const supportAuthor = views?.supportAuthor ?? publicAuthor
  const sent =
    opts.senderType === 'visitor'
      ? (
          await sendVisitorMessage(
            {
              conversationId,
              content: prepared.content,
              attachments: prepared.attachments,
              // Provenance/dedup metadata (the reply-by-email path's
              // emailMessageId) rides along onto the conversation-parented row
              // — the metadata->>'emailMessageId' dedupe is parent-agnostic.
              metadata: input.metadata as ConversationMessageMetadata | undefined,
            },
            publicAuthor,
            opts.actor,
            prepared.contentJson,
            // This module's caller owns the ticket.replied signal for it. The
            // conversation send checks the length again, so it takes the same
            // limit this write was given.
            { fromTicketThread: true, maxContentLength: opts.maxContentLength }
          )
        ).message
      : (
          await sendAgentMessage(
            conversationId,
            prepared.content,
            publicAuthor,
            opts.actor,
            prepared.attachments,
            prepared.contentJson,
            input.metadata as ConversationMessageMetadata | undefined,
            // The agent caller checked the ticket, and a tracker reply-all is
            // a system effect, so the pair's conversation is not checked again.
            // This module's caller owns the ticket.replied signal for it.
            {
              systemCascade: true,
              notifyCustomer: opts.notifyCustomer,
              fromTicketThread: true,
              receiptKey: opts.receiptKey,
            }
          ).then((result) => {
            // The pair already holds this attempt's reply: the ticket side has
            // nothing left to do either.
            if (result.alreadySent) throw new ReplyAlreadySentError()
            return result
          })
        ).message
  const message = { ...sent, author: supportAuthor }

  const updatedAt = new Date(message.createdAt)
  await db.update(tickets).set({ updatedAt }).where(eq(tickets.id, input.ticketId))
  // No envelope: `ticket` was read before the pair send, which may have moved
  // it. The publish reads its owner at send time.
  publishTicketEvent(input.ticketId, { kind: 'ticket_message', ticketId: input.ticketId, message })
  // The reaction to the conversation's message also recomputes the first
  // response, but only a few seconds later, so a reply that sets it does so
  // here too and the caller's webhook carries it. Best-effort: the message
  // landed, and the reaction corrects the value if this fails.
  let firstResponseAt = ticket.firstResponseAt
  const added = { createdAt: updatedAt, isInternal: false }
  if (opts.senderType === 'agent' && messageCanMoveFirstResponse(firstResponseAt, added, 'added')) {
    try {
      const change = await recomputeTicketFirstResponse(input.ticketId)
      if (change) firstResponseAt = change.firstResponseAt
    } catch (err) {
      log.warn(
        { err, ticket_id: input.ticketId },
        'ticket first response recompute after a paired reply failed'
      )
    }
  }
  const updated: Ticket = { ...ticket, updatedAt, firstResponseAt }
  if (firstResponseAt !== ticket.firstResponseAt) publishFirstResponseChange(updated)
  return { message, ticket: updated }
}

/**
 * A message written straight on a pair's conversation is a reply on its
 * ticket: a customer message (the widget, the portal Messages thread, an
 * email reply to the conversation's address) or a teammate's reply typed in
 * the conversation view. Does what a reply from the ticket view does: bumps
 * `tickets.updatedAt` (listMyTickets orders by it), makes a teammate who
 * replied a watcher (reason 'replier'; never a service principal such as an
 * API key), makes the requester who replied a watcher again (reason
 * 'requester', as appendRequesterReply does) and a customer the ticket was
 * shared with likewise (reason 'participant'); an existing row and its mute
 * are left alone. Then signals `ticket.replied`. Called by the conversation send
 * after its own `message.created`; a conversation with no customer ticket
 * does nothing. Messages the ticket side writes onto the pair never come
 * through here: their callers do all of this for themselves.
 */
export async function emitPairTicketReplied(
  conversationId: ConversationId,
  actor: Actor,
  message: ConversationMessageDTO
): Promise<void> {
  const ticketId = await resolvePairTicketIdForConversation(conversationId)
  if (!ticketId) return
  const updatedAt = new Date(message.createdAt)
  await db.update(tickets).set({ updatedAt }).where(eq(tickets.id, ticketId))
  const ticket = { ...(await loadTicketOr404(ticketId)), updatedAt }
  if (message.senderType === 'agent' && actor.principalType === 'user' && actor.principalId) {
    await safeSubscribeToTicket(actor.principalId, ticketId, 'replier')
  } else if (
    message.senderType === 'visitor' &&
    ticket.requesterPrincipalId &&
    actor.principalId === ticket.requesterPrincipalId
  ) {
    await safeSubscribeToTicket(ticket.requesterPrincipalId, ticketId, 'requester')
  } else if (
    message.senderType === 'visitor' &&
    actor.principalId &&
    (await (
      await import('@/lib/server/domains/conversation/conversation-participant.service')
    ).hasParticipantThreadAccess(conversationId, actor.principalId))
  ) {
    // A customer the ticket was shared with watches it again the same way.
    await safeSubscribeToTicket(actor.principalId, ticketId, 'participant')
  }
  await emitTicketReplied(actor, ticket, message)
}

/** Agent reply on a customer ticket thread (customer-visible). A ticket the
 *  actor cannot see is NotFound. */
export async function sendTicketMessage(
  actor: Actor,
  input: SendTicketMessageInput
): Promise<{ message: ConversationMessageDTO }> {
  assertCan(actor, PERMISSIONS.TICKET_REPLY, 'reply to this ticket')
  const principalId = requireAgentPrincipal(actor)
  const visible = await assertTicketVisible(input.ticketId, actor)
  // A tracker's Reply all carries text only: its copies reach tickets the sender
  // may not see, so nothing is written, not even on the tracker, when it has
  // files. Elsewhere the ask is ignored, as the schema says.
  if (input.replyAll && visible.type === 'tracker' && (input.attachments?.length ?? 0) > 0) {
    throw new ValidationError('REPLY_ALL_ATTACHMENTS', 'Reply all cannot include attachments')
  }
  // A retry of a reply that was stored answers with that reply and stops:
  // nothing below runs twice, least of all a tracker's fan-out to every
  // customer ticket it tracks.
  const receiptKey = ticketReplyReceiptKey(principalId, input)
  if (receiptKey) {
    const sent = await sentTicketReply(receiptKey, principalId)
    if (sent) return { message: sent }
  }
  const written = await insertTicketMessage(input, principalId, {
    ticket: visible,
    senderType: 'agent',
    isInternal: false,
    actor,
    receiptKey,
  }).catch((error: unknown) => {
    // An overlapping send of the same attempt committed first.
    if (!receiptKey || !(error instanceof ReplyAlreadySentError)) throw error
    return null
  })
  if (!written) {
    const sent = await sentTicketReply(receiptKey!, principalId)
    if (!sent) throw new ConflictError('REPLY_ALREADY_SENT', 'This reply was already sent')
    return { message: sent }
  }
  const { message, ticket } = written
  // Replying opts the agent in as a watcher (reason 'replier'). Must never
  // fail the send itself; note authors and visitor replies subscribe nobody.
  await safeSubscribeToTicket(principalId, input.ticketId, 'replier')
  // A tracker's reply-all fans the reply onto every customer ticket it tracks
  // (§4.9's message-axis counterpart of the status cascade). The stamp guard
  // keeps a relayed copy from fanning again; a non-tracker ticket ignores the
  // ask (its own reply already went to its one thread).
  if (input.replyAll && ticket.type === 'tracker' && !input.metadata?.repliedAllFromTicketId) {
    await cascadeTrackerReplyAll(ticket, input, principalId, actor)
  }
  // Agent/integration-facing signal, fire-and-forget after the write commits.
  // On a linked pair this rides ALONGSIDE the delegate's `message.created`
  // (notification matrix: the watcher fan-out — the requester included through
  // their subscription row, B18 — is ticket-side, unchanged by the redirect).
  void emitTicketReplied(actor, ticket, message)
  return { message }
}

/**
 * Fan a tracker's reply-all onto every customer ticket it tracks (§4.9's
 * message-axis counterpart of cascadeTrackerStatus in ticket.service). Each
 * linked ticket takes the reply through insertTicketMessage itself, so the
 * Phase 1a redirect lands a paired ticket's copy in its CONVERSATION (the
 * full conversation write pipeline owns the side effects from there) and a
 * standalone ticket keeps the copy on its own thread. Every copy is stamped
 * `repliedAllFromTicketId`, and the send path refuses to fan a reply that
 * already carries the stamp — the stamp outranks the ask, so a copy relayed
 * back onto a tracker cannot bounce the reply between trackers. Per-link
 * best-effort: the tracker's own reply already committed, so one failing link
 * is logged, not fatal. The tracker was checked once by `sendTicketMessage`;
 * the copies are a system effect, so they reach every linked ticket, also ones
 * the sender cannot see, with the sender as author (`insertTicketMessage`
 * makes no visibility check). The dynamic import breaks the
 * ticket-message.service <-> ticket-links static cycle (ticket-links imports
 * emitTicketSystemMessage from this module).
 */
async function cascadeTrackerReplyAll(
  tracker: Ticket,
  input: SendTicketMessageInput,
  principalId: PrincipalId,
  actor: Actor
): Promise<void> {
  const { listLinkedTicketIds } = await import('./ticket-links.service')
  const linkedIds = await listLinkedTicketIds(tracker.id)
  for (const linkedId of linkedIds) {
    try {
      await insertTicketMessage(
        {
          ticketId: linkedId,
          content: input.content,
          contentJson: input.contentJson,
          attachments: input.attachments,
          metadata: { ...input.metadata, repliedAllFromTicketId: tracker.id },
        },
        principalId,
        { senderType: 'agent', isInternal: false, actor }
      )
    } catch (err) {
      log.warn(
        { err, tracker_id: tracker.id, linked_id: linkedId },
        'tracker reply-all: link failed'
      )
    }
  }
}

/** Agent-only internal note on a ticket thread (never customer-visible). A
 *  ticket the actor cannot see is NotFound. */
export async function addTicketNote(
  actor: Actor,
  input: AddTicketNoteInput
): Promise<{ message: ConversationMessageDTO }> {
  assertCan(actor, PERMISSIONS.TICKET_NOTE, 'add a note to this ticket')
  const principalId = requireAgentPrincipal(actor)
  const visible = await assertTicketVisible(input.ticketId, actor)
  const { message, ticket } = await insertTicketMessage(input, principalId, {
    ticket: visible,
    senderType: 'agent',
    isInternal: true,
    actor,
  })
  // The note stays the ticket's own (the redirect above never touches an
  // internal note). Only when its author ASKS does a copy travel back along
  // the ticket's provenance links, so the conversation an internal task was
  // opened from shows what came of it — a deliberate hand-off, not a running
  // transcript of the specialist's working notes. The pair exclusion and the
  // loop stamp still bound where an asked-for copy may land, and both live in
  // the cross-post itself (ticket-conversation-link.service.ts). Best-effort
  // there, so this await cannot fail the note.
  if (input.shareWithConversation) {
    await crossPostTicketNote(
      ticket,
      {
        // The stored text, not the raw input: a rich note resolves its plain
        // fallback in insertTicketMessage.
        content: message.content,
        authorPrincipalId: principalId,
        metadata: input.metadata as ConversationMessageMetadata | undefined,
      },
      actor
    )
  }
  // @-mentions get the same rows and alerts as a mention in a conversation
  // note: the note is a conversation_messages row either way. Awaited before
  // the note-added event, whose watcher notice skips anyone this mentioned.
  // Never throws, so it cannot fail the note.
  await syncConversationMessageMentions({
    conversationMessageId: message.id,
    ticketId: ticket.id,
    mentionedIds: extractMentions(message.contentJson),
    authorPrincipalId: principalId,
    authorName: message.author?.displayName ?? 'A teammate',
    content: message.content,
    contentJson: message.contentJson,
  })
  void emitTicketNoteAdded(actor, ticket, message)
  return { message }
}

export interface TicketMessagePage {
  messages: ConversationMessageDTO[]
  hasMore: boolean
}

/**
 * A page of a ticket's thread, newest-loaded last (keyset on createdAt,id before
 * the cursor). `includeInternal` gates agent-only notes; a requester view passes
 * false. Soft-deleted messages are excluded.
 *
 * CONVERGENCE PHASE 0: a customer ticket's thread IS the pair union — this
 * delegates to the pair-thread union loader (pair-thread.service.ts), which
 * merges the legacy ticket-parented messages with the linked conversation's
 * messages. A standalone or back-office/tracker ticket degenerates to the
 * pre-convergence ticket-only read (byte-identical); the `before` message-id
 * cursor and this return shape are unchanged, so every caller (the inbox
 * pager, the requester portal/widget, the transcript export, the Summarize
 * chip, MCP/API v1) wires in without a signature change. The pair loader's
 * module doc carries the pair rule, merge contract, and audience rule.
 *
 * `all: true` returns the ENTIRE ordered thread (oldest-first, no page window,
 * no cursor), for callers that need the thread head as well as its tail — the
 * copilot grounding loader (`loadTicketGroundingContext`), which must never drop
 * the original request on a long thread the way the default newest-page window
 * silently would.
 */
export async function listTicketMessages(
  ticketId: TicketId,
  opts: Parameters<typeof listPairThreadMessages>[1] = {}
): Promise<TicketMessagePage> {
  return listPairThreadMessages(ticketId, opts)
}

export interface AgentTicketMessagePage {
  messages: AgentConversationMessageDTO[]
  hasMore: boolean
}

/**
 * Agent-view page of a ticket's thread: `listTicketMessages` plus the same
 * reactions/flags enrichment the conversation inbox already applies via
 * `enrichMessagesForAgent` (unified inbox §2.5 — ticket messages now carry
 * reactions/flags too, see message.actions.ts). A sibling function rather
 * than a parameter on `listTicketMessages` because that fn's return type
 * (`TicketMessagePage`, bare `ConversationMessageDTO[]`) is also used by the
 * requester portal and the transcript export, neither of which may ever see
 * agent-only reaction/flag data — keeping them as two functions makes that
 * split a type-level guarantee instead of a runtime opt.  Quackback AI post-
 * suggestions and pending-action pointers don't exist on ticket threads yet,
 * hence the empty map.
 */
export async function listTicketMessagesForAgent(
  ticketId: TicketId,
  viewerPrincipalId: PrincipalId,
  opts: { before?: string; includeInternal?: boolean } = {}
): Promise<AgentTicketMessagePage> {
  const page = await listTicketMessages(ticketId, { ...opts, preferAccountName: true })
  const messages = await enrichMessagesForAgent(page.messages, viewerPrincipalId, new Map())
  return { messages, hasMore: page.hasMore }
}
