/**
 * Conversation domain service for the support inbox (channel-agnostic). Postgres is the source of truth; after each write
 * commits we publish a real-time event over Postgres pub/sub (offline in-app /
 * email notifications are dispatched separately by the events pipeline).
 *
 * Two send paths, deliberately separate so sender side is decided server-side
 * and never trusted from the client:
 *   - sendVisitorMessage: the conversation owner posts (senderType 'visitor').
 *   - sendAgentMessage:    a team member replies (senderType 'agent').
 */
import { afterReply } from '@/lib/server/messages/after-reply'
import { fallbackAuthor, loadReplyProfiles } from '../principals/principal-display'
import type { ConversationStatusOrigin } from '@/lib/server/events/types'
import { writeEventsToOutbox } from '@/lib/server/events/outbox-dispatch'
import {
  db,
  eq,
  and,
  isNull,
  isNotNull,
  lte,
  inArray,
  sql,
  conversations,
  conversationMessages,
  ticketConversations,
  principal,
  user,
  type Conversation,
  type Ticket,
  type ConversationSystemEvent,
  withWorkflowAttribution,
  type AssistantPendingActionSurface,
  type ConversationMessageMetadata,
} from '@/lib/server/db'
import { resolveBlockReply, type BlockReplyInput, type ResolvedBlockReply } from './block-reply'
import { prepareConversationAssignee } from '../principals/inbox-assignment'
import { isTeamMember } from '@/lib/shared/roles'
import type {
  ConversationAttachment,
  ConversationMessage,
  ConversationMessageCitation,
  Team,
  Transaction,
} from '@/lib/server/db'
import { recordTeamChange, teamSkipReason, type TeamWatch } from './routing/team-watch'
import { getTeam, setRoundRobinCursor } from '@/lib/server/domains/teams'
import { isBlocked } from '@/lib/server/domains/principals/blocking'
import type {
  ConversationId,
  ConversationMessageId,
  PrincipalId,
  SegmentId,
  TeamId,
  TicketId,
} from '@quackback/ids'
import { NotFoundError, ValidationError, ForbiddenError, ConflictError } from '@/lib/shared/errors'
import {
  channelFromVisitorTransport,
  channelCloseSystemCopy,
  getChannelDescriptor,
} from '@/lib/shared/channels'
import { isThreadAddressedChannel, pendingChannelDelivery } from './conversation.channel-delivery'
import {
  canSendVisitorMessage,
  canStartConversation,
  canActAsAgent,
  mayExplainVisitorRefusal,
  canDeleteMessage,
} from '@/lib/server/policy/conversation'
import type { Actor, SystemCascadeOptions } from '@/lib/server/policy/types'
import {
  assertConversationVisible,
  loadConversationForWrite,
  loadConversationOr404,
} from './conversation-visibility'
import {
  HANDOFF_REASON_LABELS,
  CONVERSATION_SPAM_FILED_BY_LABELS,
  type ConversationStatus,
  type ConversationPriority,
  type ConversationEndReason,
  type ConversationSpamFiledBy,
  type ConversationDTO,
  type ConversationSide,
  type AgentConversationMessageDTO,
  type ConversationMessageDTO,
  type ConversationAuthorDTO,
  asAgentMessage,
} from '@/lib/shared/conversation/types'
import {
  applyVisitorReopenStatus,
  applyAgentReopenStatus,
  shouldWakeSnoozedOnTriage,
  resolvedAtForStatus,
  shouldRequeueOnAgentOffline,
  unreadWatermarkFromAnchor,
  isHeldInSpam,
  SPAM_MARKER_CLEARED,
} from './conversation.lifecycle'
import {
  publishConversationEvent,
  publishConversationMessage,
  publishAgentConversationEvent,
  publishConversationUpdate,
  publishTyping,
  publishTicketEvent,
} from '@/lib/server/realtime/conversation-channels'
import type { ScopedRow } from '@/lib/server/policy/row-scope'
import { currentOwnerOf, hasNoCurrentOwnerSql } from '@/lib/server/policy/current-owner'
import { conversationScopeOf } from '@/lib/server/realtime/inbox-envelope'
import { publishInboxRemoval } from '@/lib/server/realtime/inbox-publish'
import {
  validateContent,
  preview,
  richMessageFallbackLabel,
  resolveMessageContent,
} from '@/lib/server/messages/message-core'
import {
  lockConversationForPreview,
  newestCustomerVisibleMessage,
  previewOfStoredMessage,
} from './conversation.preview'
import { singleLineSubject } from '@quackback/email/subject'
import { resolveAttachments, linkFilesToMessage } from '@/lib/server/domains/files/files.service'
import {
  notifyVisitorMessage,
  notifyAgentReply,
  notifyConversationStarted,
} from './conversation.notify'
import { resolveReplyRecipient } from './conversation.recipient'
import { hasParticipantThreadAccess, markParticipantRead } from './conversation-participant.service'
import {
  assertMessageParentVisible,
  lockGitHubMessageForChange,
  permissionParentOf,
  type MessageParent,
} from './message-parent'
import { realEmail } from '@/lib/shared/anonymous-email'
import {
  conversationToDTO,
  slaDtoFor,
  toConversationDTO,
  translationStateFrom,
  toMessageDTO,
  authorFromInput,
  resolveAuthor,
  resolveAuthorAudiences,
  enrichMessageForAgent,
} from './conversation.query'
import {
  recordVisitorEvents,
  emitConversationCreated,
  emitMessageCreated,
  emitMessageNoteCreated,
  emitMessageDeleted,
  emitConversationStatusChanged,
  emitConversationAssigned,
  emitConversationPriorityChanged,
  emitConversationCsatSubmitted,
  emitConversationCsatCommentAdded,
  emitConversationCsatChanged,
} from './conversation.webhooks'
import { dispatchAssistantHandedOff, buildEventActor } from '@/lib/server/events/dispatch'
import { classifyConversationAttributes } from '@/lib/server/domains/conversation-attributes/ai-classification.service'
import { extractMentions } from '@/lib/server/domains/posts/extract-mentions'
import { syncConversationMessageMentions } from './sync-conversation-mentions'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import type { TiptapContent } from '@/lib/shared/db-types'
import { CSAT_WORDS } from '@/lib/shared/csat-words'
import { normalizeLocale } from '@/lib/shared/i18n'
import type {
  ConversationAuthorInput,
  SendVisitorMessageInput,
  SendVisitorMessageResult,
  SendAgentMessageResult,
} from './conversation.types'
import { logger } from '@/lib/server/logger'
import { ReplyAlreadySentError, claimReply, sentReplyId } from './reply-receipt'
import { activeTestOwnerOf, notTestPrincipal, testOwnerOf } from '@/lib/server/test-data'

const log = logger.child({ component: 'conversation' })

/** Actor for system-initiated events (auto-routing): no principal, service type. */
function systemActor(): Actor {
  return {
    principalId: null,
    role: null,
    principalType: 'service',
    segmentIds: new Set<SegmentId>(),
  }
}

/**
 * The caller's author with the name the thread shows for it, for webhooks and
 * workflow events. The caller's name can be stale or, for a personal API key,
 * the key's own name where the thread shows its creator.
 */
function withShownName(
  input: ConversationAuthorInput,
  shown: Pick<ConversationAuthorDTO, 'displayName'>
): ConversationAuthorInput {
  return { ...input, displayName: shown.displayName ?? input.displayName }
}

/** Normalize a captured email; returns undefined when it isn't plausibly one. */
function normalizeEmail(raw: string | undefined): string | undefined {
  const email = raw?.trim().toLowerCase() ?? ''
  if (!email || email.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return undefined
  return email
}

/**
 * A conversation the actor may see (`assertConversationVisible`: its visitor,
 * or a teammate whose scope admits it), or one whose paired customer ticket
 * was shared with them (ticket sharing). Anyone else gets NotFound, never
 * Forbidden. Only the customer-facing paths a shared customer uses read
 * through here; every agent path keeps `assertConversationVisible`.
 */
export async function assertConversationViewable(
  conversationId: ConversationId,
  actor: Actor
): Promise<Conversation> {
  try {
    return await assertConversationVisible(conversationId, actor)
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err
    const shared = await sharedTicketConversation(conversationId, actor)
    if (!shared) throw err
    return shared
  }
}

/**
 * The conversation when the actor reaches it as a customer its paired ticket
 * was shared with, else null. Looked up only after the visibility check said
 * no, so the common paths pay nothing for it.
 */
async function sharedTicketConversation(
  conversationId: ConversationId,
  actor: Actor
): Promise<Conversation | null> {
  if (!actor.principalId || actor.principalType === 'service') return null
  const [row] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, conversationId))
    .limit(1)
  if (!row || !(await isSharedTicketParticipant(row, actor))) return null
  return row
}

/**
 * Whether the actor reaches this conversation as a customer its paired ticket
 * was shared with, rather than as its visitor or a teammate (ticket sharing,
 * conversation-participant.service's `hasParticipantThreadAccess`).
 */
export async function isSharedTicketParticipant(
  conversation: Pick<Conversation, 'id' | 'visitorPrincipalId'>,
  actor: Actor,
  executor?: Parameters<typeof hasParticipantThreadAccess>[2]
): Promise<boolean> {
  if (!actor.principalId || actor.principalType === 'service') return false
  if (actor.principalId === conversation.visitorPrincipalId) return false
  return hasParticipantThreadAccess(conversation.id, actor.principalId, executor)
}

/**
 * Agent action: record a contact email for a conversation's (typically
 * anonymous) visitor so status updates can reach them — e.g. captured inline
 * when tracking the conversation as a post. Reuses the same reusable
 * `principal.contact_email` slot as pre-chat capture and never overwrites an
 * address already on file. A non-plausible email is a no-op (`captured: false`),
 * so a stray value can't block the caller.
 */
export async function captureVisitorContactEmail(
  conversationId: ConversationId,
  rawEmail: string,
  actor: Actor
): Promise<{ captured: boolean }> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const email = normalizeEmail(rawEmail)
  if (!email) return { captured: false }
  const conversation = await assertConversationVisible(conversationId, actor)
  await db.transaction(async (tx) => {
    // Reusable contact on the visitor principal (survives across conversations).
    await tx
      .update(principal)
      .set({ contactEmail: email })
      .where(and(eq(principal.id, conversation.visitorPrincipalId), isNull(principal.contactEmail)))
    // Mirror onto the conversation so the agent inbox surfaces the address too.
    await tx
      .update(conversations)
      .set({ visitorEmail: email })
      .where(and(eq(conversations.id, conversationId), isNull(conversations.visitorEmail)))
  })

  // Changelog auto-subscribe touchpoint (Changelog Settings §2): "conversation
  // contact" — the moment a previously-anonymous visitor's email becomes known.
  const { ensureAutoSubscribed } =
    await import('@/lib/server/domains/changelog/changelog-subscription.service')
  ensureAutoSubscribed(conversation.visitorPrincipalId).catch((err) =>
    log.error({ err }, 'failed to auto-subscribe to changelog on contact capture')
  )

  return { captured: true }
}

/**
 * Look up the block message a structured reply claims to answer, plus
 * whether it's already been answered, and resolve the canonical echo (or
 * null to degrade — see block-reply.ts's resolveBlockReply for every case).
 * A standalone read, not inside sendVisitorMessage's transaction: the
 * "already answered" check is best-effort — the run's atomic
 * waiting->running claim (workflow.engine.ts's resumeWorkflowRun), not this,
 * is the true arbiter of a losing double-tap (see block-reply.ts's module
 * doc) — so relaxing it to a plain read costs nothing real and keeps the
 * overwhelmingly common non-blockReply send from paying for a lookup it
 * never needs.
 *
 * Exported (SF3) so functions/conversation.ts's "prevent replies to closed
 * conversations" gate can run this SAME resolution before rejecting a send —
 * it needs to know whether a blockReply is a genuine match (not just present
 * on the payload) before letting it bypass that gate. sendVisitorMessage
 * below still re-resolves independently when it actually runs; the redundant
 * read only ever happens on that gate's narrow, opt-in, already-closed path.
 */
export async function resolveVisitorBlockReply(
  conversationId: ConversationId,
  input: BlockReplyInput
): Promise<ResolvedBlockReply | null> {
  const [blockMessage] = await db
    .select({
      id: conversationMessages.id,
      conversationId: conversationMessages.conversationId,
      senderType: conversationMessages.senderType,
      metadata: conversationMessages.metadata,
    })
    .from(conversationMessages)
    .where(eq(conversationMessages.id, input.inReplyToMessageId as ConversationMessageId))
    .limit(1)

  // A blockReply may only ever answer a block posted on the SAME
  // conversation it's arriving on — never an error, just degrades like any
  // other invalid reference.
  const belongsHere = blockMessage?.conversationId === conversationId
  const [alreadyAnswered] = belongsHere
    ? await db
        .select({ id: conversationMessages.id })
        .from(conversationMessages)
        .where(
          and(
            eq(conversationMessages.conversationId, conversationId),
            sql`${conversationMessages.metadata}->'blockReply'->>'inReplyToMessageId' = ${input.inReplyToMessageId}`
          )
        )
        .limit(1)
    : []

  return resolveBlockReply(belongsHere ? blockMessage : null, !!alreadyAnswered, input)
}

/**
 * The account email a visitor has proven they own, or null. Confirmed means
 * the account's address is verified: a sign-in through the mailbox or an
 * identity provider, or a widget identity token the host app signed. An
 * anonymous visitor has none, and neither does a password sign-up nobody
 * confirmed. Read from the account, never from what the caller passed, so no
 * channel can vouch for an address on the visitor's behalf.
 */
async function confirmedAccountEmail(principalId: PrincipalId): Promise<string | null> {
  try {
    const [row] = await db
      .select({ email: user.email, emailVerified: user.emailVerified, type: principal.type })
      .from(principal)
      .innerJoin(user, eq(user.id, principal.userId))
      .where(eq(principal.id, principalId))
      .limit(1)
    if (!row || row.type === 'anonymous' || !row.emailVerified) return null
    return normalizeEmail(realEmail(row.email) ?? undefined) ?? null
  } catch (err) {
    // Unreadable means unproven: the spam filter still runs, just untrusted.
    log.warn({ err, principal_id: principalId }, 'confirmed account email unreadable')
    return null
  }
}

/** Visitor send. Starts a conversation when no conversationId is supplied. */
export async function sendVisitorMessage(
  input: SendVisitorMessageInput,
  author: ConversationAuthorInput,
  actor: Actor,
  contentJson?: TiptapContent | null,
  /** `fromTicketThread`: the ticket side wrote this message onto its pair
   *  (ticket-message.service's redirect), and that caller decides whether it
   *  is a ticket reply, so this send does not signal one itself. */
  opts: {
    fromTicketThread?: boolean
    /** The longest `content` this send stores. The composer's limit unless
     *  the caller is the inbound email path, whose bound is its own. Never
     *  read from the request: only server code names another limit. */
    maxContentLength?: number
  } = {}
): Promise<SendVisitorMessageResult> {
  // Defense in depth: every visitor-ingress channel funnels through here, so a
  // blocked visitor is refused at the shared seam even if a future channel
  // forgets its own pre-check. A single indexed PK read on a low-volume path.
  if (await isBlocked(author.principalId)) {
    throw new ForbiddenError('BLOCKED', 'You are not able to send messages here.')
  }

  // Phase C conversational block layer (slice C-1): resolve a structured
  // reply BEFORE deriving `content` below — a valid resolution supplies its
  // own server-derived canonical echo (the client's own display text is
  // NEVER trusted) and forgoes any client-supplied rich doc; an invalid/
  // stale/second one simply resolves to null and the rest of this function
  // proceeds exactly as an ordinary free-text send (never an error). A
  // blockReply targeting no conversation at all (a brand-new thread) can
  // never be valid — nothing to have parked a block on yet.
  const resolvedBlockReply =
    input.blockReply && input.conversationId
      ? await resolveVisitorBlockReply(input.conversationId, input.blockReply)
      : null

  const attachments = await resolveAttachments(input.attachments, {
    principalId: author.principalId,
    canAttachAnyFile: false,
  })
  // Rich-composer doc (inline embeds/images): sanitized on write, like the agent
  // path — but no mention extraction (a visitor carries no team @-mentions), and
  // visitor-authored inline images may only reference our own storage. A
  // resolved block reply carries no rich doc of its own (its content IS the
  // canonical echo), so any client-supplied contentJson alongside it is dropped.
  const safeContentJson = resolvedBlockReply
    ? null
    : contentJson
      ? sanitizeTiptapContent(contentJson, { restrictImagesToTrustedOrigins: true })
      : null
  // A text-less rich message is valid only when it carries an inline image or a
  // shared post; this label also backs the list preview + notification body. A
  // doc with neither (an empty doc) yields '' → treated as no content below.
  const fallbackLabel = resolvedBlockReply ? '' : richMessageFallbackLabel(safeContentJson)
  // Empty content is valid when there are attachments OR a doc with a real
  // content node (image/embed-only message). resolveMessageContent derives a
  // plaintext mirror from the doc when the caller sent blank content
  // alongside a text-bearing one (e.g. a client that only serializes contentJson).
  // A resolved block reply's content is already guaranteed non-empty by
  // resolveBlockReply's own per-kind validation, so it skips validateContent.
  const content = resolvedBlockReply
    ? resolvedBlockReply.content
    : validateContent(
        resolveMessageContent(input.content, safeContentJson),
        attachments.length > 0 || !!fallbackLabel,
        opts.maxContentLength
      )
  // A stored blockReply only ever comes from the server match above: one a
  // caller supplies in metadata is dropped, so it cannot pose as a rating or
  // keep a closed thread closed.
  const { blockReply: _callerBlockReply, ...callerMetadata } = input.metadata ?? {}
  const messageMetadata: ConversationMessageMetadata | null = resolvedBlockReply
    ? { ...callerMetadata, ...resolvedBlockReply.metadata }
    : Object.keys(callerMetadata).length > 0
      ? callerMetadata
      : null

  // A new thread's fixed spam rules (the burst rule: one sender opening threads
  // faster than a person types) are decided BEFORE the thread exists, so a
  // filed thread is filed in its insert and raises nothing, like cold email a
  // fixed rule files: no team email or bell, no created or message event (so
  // no webhook, workflow or SLA clock), no inbox update and no routing. The
  // sender is the visitor's own real address, else one they gave before the
  // chat. Only the AI classifier runs after the create.
  const visitorEmail = normalizeEmail(input.visitorEmail)
  const spamSenderEmail = input.conversationId
    ? null
    : (normalizeEmail(realEmail(author.email) ?? undefined) ?? visitorEmail ?? null)
  // Only an address the visitor proved they own may match the workspace trust
  // list. One typed before the chat still keys the burst rule, but proves
  // nothing about who they are.
  const trustedSpamSenderEmail = input.conversationId
    ? null
    : await confirmedAccountEmail(author.principalId)
  const fixedSpamSignal = input.conversationId
    ? null
    : await import('./conversation.spam-filter').then((m) =>
        m.fixedSpamSignalFor(
          { senderEmail: spamSenderEmail, trustedSenderEmail: trustedSpamSenderEmail },
          author.principalId
        )
      )

  let created = false
  let writesAsParticipant = false
  // The conversation's status BEFORE this message, so the assistant trigger can
  // tell a genuinely reopened thread from one a human deliberately closed.
  let priorStatus: ConversationStatus | null = null
  // A customer message on a conversation in Spam is kept, but the thread stays
  // closed and in Spam with no alerts — see isHeldInSpam.
  let heldInSpam = false
  const txResult = await db.transaction(async (tx) => {
    // Email capture updates the visitor as well as the conversation. Lock the
    // visitor first, as a merge or removal does, even for a new thread or a rating.
    if (visitorEmail) {
      const [visitor] = await tx
        .select({ id: principal.id })
        .from(principal)
        .where(eq(principal.id, author.principalId))
        .for('no key update')
      if (!visitor) {
        if (input.conversationId) {
          throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
        }
        throw new NotFoundError('PRINCIPAL_NOT_FOUND', 'Visitor not found')
      }
    }
    let conversation: Conversation
    if (input.conversationId) {
      // Lock the chat before inserting, in the same order as visitor removal.
      // A rating must not upgrade its lock while another insert holds KEY SHARE
      // on the chat and waits to update it.
      const isRating = resolvedBlockReply?.metadata.blockReply?.kind === 'csat'
      const [existing] = await tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, input.conversationId))
        .for(isRating ? 'update' : 'no key update')
      if (!existing) {
        throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
      }
      // A customer the paired ticket was shared with writes on the requester's
      // thread as themselves (ticket sharing): checked only when ownership
      // says no, inside the transaction so a share removed a moment ago no
      // longer counts. They reply; they never answer the requester's
      // structured blocks, and their message moves none of the requester's own
      // state (read watermark, channel, pre-chat email).
      if (!canSendVisitorMessage(actor, existing).allowed) {
        writesAsParticipant = await isSharedTicketParticipant(existing, actor, tx)
      }
      if (writesAsParticipant && resolvedBlockReply) {
        throw new ForbiddenError(
          'FORBIDDEN',
          'Only the person who opened this ticket can answer this'
        )
      }
      const access = { participant: writesAsParticipant }
      const decision = canSendVisitorMessage(actor, existing, access)
      if (!decision.allowed) {
        // Hide existence from non-owners; surface the real reason otherwise.
        if (!mayExplainVisitorRefusal(actor, existing, access).allowed) {
          throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
        }
        throw new ForbiddenError('FORBIDDEN', decision.reason)
      }
      // Refuse before storing a reply so the block stays answerable after close.
      if (isRating && existing.status !== 'closed') {
        throw new ConflictError(
          CSAT_CONVERSATION_OPEN,
          'This conversation is still open. It can be rated once it is resolved.'
        )
      }
      conversation = existing
      priorStatus = existing.status
      heldInSpam = isHeldInSpam(existing)
    } else {
      const start = canStartConversation(actor)
      if (!start.allowed) throw new ForbiddenError('FORBIDDEN', start.reason)
      // A test customer's thread goes straight to the teammate trying it out,
      // never through routing to whoever else is online.
      const testOwner = await activeTestOwnerOf(author.principalId, tx)
      const [createdConv] = await tx
        .insert(conversations)
        .values({
          visitorPrincipalId: author.principalId,
          channel: 'messenger',
          status: fixedSpamSignal ? 'closed' : 'open',
          subject: preview(singleLineSubject(content) || fallbackLabel, attachments),
          // In the insert, so a workflow the creation fires already sees it.
          visitorLocale: input.visitorLocale ? normalizeLocale(input.visitorLocale) : null,
          ...(testOwner ? { assignedAgentPrincipalId: testOwner } : {}),
          // The Spam-view shape autoFileConversationAsSpam writes, in the
          // insert so the thread is never open.
          ...(fixedSpamSignal
            ? {
                resolvedAt: new Date(),
                endReason: 'spam' as const,
                endNote: `Auto-filed by the spam filter (${CONVERSATION_SPAM_FILED_BY_LABELS[fixedSpamSignal]})`,
                spamReason: fixedSpamSignal,
              }
            : {}),
        })
        .returning()
      conversation = createdConv
      created = true
    }

    const [message] = await tx
      .insert(conversationMessages)
      .values({
        conversationId: conversation.id,
        principalId: author.principalId,
        senderType: 'visitor',
        content,
        contentJson: safeContentJson,
        attachments: attachments.length > 0 ? attachments : null,
        metadata: messageMetadata,
      })
      .returning()
    await linkFilesToMessage(tx, attachments, message!.id)

    // Capture a pre-chat email once, only when none is recorded yet — a later
    // send can't overwrite an address the visitor already gave.
    const captureEmail = writesAsParticipant || conversation.visitorEmail ? undefined : visitorEmail

    // SF3: a matched structured reply (resolvedBlockReply non-null) answering
    // a block posted on an already-closed conversation is the intended
    // post-close CSAT/button flow, not the customer reopening the thread —
    // see applyVisitorReopenStatus's doc.
    // A thread a fixed spam rule filed in its insert stays closed (resolvedAt
    // then keeps the filing time, below), and nobody is waiting on a reply.
    const filedInInsert = created && fixedSpamSignal !== null
    const visitorNextStatus =
      heldInSpam || filedInInsert
        ? 'closed'
        : applyVisitorReopenStatus(
            conversation.status,
            !!resolvedBlockReply,
            getChannelDescriptor(conversation.channel)?.reopenOnReply ?? 'always'
          )
    const [updated] = await tx
      .update(conversations)
      .set({
        lastMessageAt: message.createdAt,
        lastMessagePreview: preview(content || fallbackLabel, attachments),
        // Visitor is active, so their side is read; a reply surfaces the thread.
        // A participant's reply moves their own watermark instead (below).
        ...(writesAsParticipant ? {} : { visitorLastReadAt: message.createdAt }),
        status: visitorNextStatus,
        // A customer message always wakes a snoozed thread — clear the timer.
        snoozedUntil: null,
        // The customer is now waiting on a reply: start the clock if it isn't
        // already running (the oldest unanswered message wins). Nobody owes
        // spam a reply, so a message held in Spam or a thread filed in its
        // insert starts no clock.
        waitingSince: filedInInsert
          ? null
          : heldInSpam
            ? conversation.waitingSince
            : (conversation.waitingSince ?? message.createdAt),
        // Keep resolvedAt consistent with the new status — a reply that reopens
        // a closed thread must clear the stale resolution timestamp. The one
        // case that stays 'closed' (the post-close matched-blockReply carve-out
        // above) must NOT bump resolvedAt to this message's time either — the
        // conversation's original resolution moment is untouched by a CSAT tap
        // answering it after the fact. A message held in Spam keeps it too:
        // resolvedAt is the filing time the spam retention sweep counts from,
        // so a sender cannot keep filed spam alive by writing again.
        resolvedAt:
          visitorNextStatus === 'closed'
            ? conversation.resolvedAt
            : resolvedAtForStatus(visitorNextStatus, message.createdAt),
        updatedAt: message.createdAt,
        ...(captureEmail ? { visitorEmail: captureEmail } : {}),
        // `channel` is the surface this conversation is CURRENTLY conducted on,
        // not the one it arrived on (that is `source`, which stays immutable
        // provenance). A widget thread whose customer replies by email must
        // become an email thread, or every channel-dependent decision downstream
        // — notably the presence gate in notifyAgentReply — keeps treating their
        // mailbox as a side channel and silently drops replies. Bidirectional on
        // purpose: moving back into the widget must restore the presence gate,
        // otherwise they would get an in-app message AND a redundant email.
        // A participant's transport says nothing about the requester's, so
        // their reply leaves the channel as it is.
        channel: writesAsParticipant
          ? conversation.channel
          : channelFromVisitorTransport(messageMetadata?.source),
      })
      .where(eq(conversations.id, conversation.id))
      .returning()
    if (writesAsParticipant) {
      await markParticipantRead(conversation.id, author.principalId, message.createdAt, tx)
    }

    // Also stash the captured email at the principal level so it survives across
    // conversations (reusable contact). Don't overwrite an existing address.
    if (captureEmail) {
      await tx
        .update(principal)
        .set({ contactEmail: captureEmail })
        .where(and(eq(principal.id, author.principalId), isNull(principal.contactEmail)))
    }

    // A spam hold suppresses both the workflow and the other event consumers.
    const considerAssistant =
      shouldConsiderAssistant(updated, priorStatus) &&
      message.metadata?.blockReply?.kind !== 'buttons'
    const outbox =
      filedInInsert || heldInSpam
        ? undefined
        : await recordVisitorEvents(tx, actor, author, message, updated, created, considerAssistant)
    return {
      conversation: updated,
      message,
      releaseEvents: outbox?.release,
      answerDirectly: considerAssistant && !outbox?.deferred,
    }
  })

  const authored = await resolveAuthorAudiences(author)
  const visitorMessage = toMessageDTO(txResult.message, authored.customerAuthor)
  const agentMessage = toMessageDTO(txResult.message, authored.supportAuthor)

  // Filed to Spam by a fixed rule in the insert: the thread is kept and
  // reviewable in the Spam view, and nothing else happens (see above).
  if (created && fixedSpamSignal) {
    log.info(
      { conversation_id: txResult.conversation.id, signal: fixedSpamSignal },
      'spam signal matched; messenger thread filed'
    )
    const filedDTO = await conversationToDTO(txResult.conversation, 'visitor')
    return { conversation: filedDTO, message: visitorMessage, created }
  }

  // A new conversation appears in the agent inbox; publish the agent-side DTO
  // there (publishConversationUpdate strips agent-only fields for the visitor).
  if (created) {
    const agentDTO = await conversationToDTO(txResult.conversation, 'agent')
    await publishConversationUpdate(agentDTO.id, agentDTO)
  }
  publishConversationMessage(
    txResult.conversation.id,
    { visitor: visitorMessage, agent: agentMessage },
    { conversationUpdated: created },
    conversationScopeOf(txResult.conversation)
  )

  // A rating given in the thread is recorded now, whether or not a workflow
  // run waits on the block. It reads the server-matched reply, never the
  // client payload.
  const matchedReply = resolvedBlockReply?.metadata.blockReply
  if (matchedReply?.kind === 'csat') {
    // Best-effort: a refused or failed rating never fails the message it came with.
    try {
      await recordCsat(txResult.conversation.id, matchedReply.rating, matchedReply.comment, actor)
    } catch (err) {
      log.warn({ err, conversationId: txResult.conversation.id }, 'csat block rating not recorded')
    }
  }

  // A brand-new conversation: try auto-routing it to an active agent. Best-
  // effort (never blocks the send), and runs outside the transaction so a store
  // hiccup can't roll back the visitor's message.
  if (created && txResult.conversation.assignedAgentPrincipalId === null) {
    await routeUnassignedConversation(txResult.conversation)
  }

  // Held in Spam: the message is stored and shown to anyone viewing the Spam
  // list (published above), and nothing else happens — no team email or bell,
  // no message event (workflow triggers, webhooks, the next-response SLA
  // re-arm), no ticket reply signal. The assistant is already skipped for a
  // closed thread (shouldConsiderAssistant).
  if (heldInSpam) {
    log.info(
      { conversation_id: txResult.conversation.id },
      'customer message held on a conversation in spam'
    )
    const heldDTO = await conversationToDTO(txResult.conversation, 'visitor')
    return { conversation: heldDTO, message: visitorMessage, created }
  }

  void notifyVisitorMessage({
    conversation: txResult.conversation,
    // Full text, not the truncated preview — notify derives its own
    // subject/preheader excerpt and renders the whole body inline.
    content: content || preview(fallbackLabel, attachments),
    contentJson: safeContentJson,
    authorName: authored.supportAuthor.displayName ?? 'A visitor',
    isFirstMessage: created,
    attachments,
  })

  await txResult.releaseEvents?.()

  // A customer message on a conversation paired with a customer ticket is a
  // reply on that ticket: signal ticket.replied, so the ticket's watchers get
  // their bell and integrations their webhook (the team-wide message bell is
  // held back on a pair for exactly this fan-out). Skipped when the ticket
  // side wrote the message (it signals for itself), on a brand-new
  // conversation (it cannot be paired yet), and for a rating, which answers a
  // close rather than replying.
  if (!created && !opts.fromTicketThread && matchedReply?.kind !== 'csat') {
    void import('@/lib/server/domains/tickets/ticket-message.service')
      .then((m) => m.emitPairTicketReplied(txResult.conversation.id, actor, agentMessage))
      .catch((err) =>
        log.warn(
          { err, conversationId: txResult.conversation.id },
          'pair ticket reply signal failed'
        )
      )
  }

  // A brand-new conversation is a spam-classification candidate: the filter
  // files only obvious spam (workspace-trusted senders bypass it), and every
  // failure leaves the thread in triage. Fire-and-forget so a slow provider
  // never delays the visitor's send. The fixed rules already ran before the
  // insert; only the AI classifier is left.
  if (created) {
    void import('./conversation.spam-filter')
      .then((m) =>
        m.maybeAutoFileSpam(txResult.conversation.id, {
          senderEmail: spamSenderEmail,
          trustedSenderEmail: trustedSpamSenderEmail,
          senderPrincipalId: author.principalId,
          subject: null,
          content: content || fallbackLabel,
          signalsChecked: true,
        })
      )
      .catch((err) => log.warn({ err }, 'spam classification failed'))
  }

  // Quackback AI, out of band: a widget customer message may trigger an assistant turn.
  // Fire-and-forget with full error isolation so it never blocks or fails the
  // customer's send; the deep gate (respond flag, AI configured, silence rule)
  // lives inside the orchestration, which the assistant domain owns.
  // CONVERGENCE PHASE 1b: pair conversations are gated OUT of the assistant
  // (isPairedWithCustomerTicket — the doc there carries the rule). The probe
  // rides the same fire-and-forget chain, so the send path stays sync-cheap
  // and the gate applies identically to the intake opening message and every
  // later visitor message on the pair. The workflow engine's explicit
  // `let_assistant_answer` action is NOT gated — a graph that deliberately
  // hands a thread to Quackback AI is the workspace's own choice, and the intake
  // table's "workflows FIRE" row keeps those graphs working.
  // A button belongs to its menu. When workflow dispatch owns the
  // decision, it will apply this same pairing gate after both events.
  if (txResult.answerDirectly) {
    void isPairedWithCustomerTicket(txResult.conversation.id)
      .then((paired) => {
        if (paired) return undefined
        return import('@/lib/server/domains/assistant/assistant.orchestrator').then((m) =>
          m.runAssistantTurnForConversation(txResult.conversation.id)
        )
      })
      .catch((err) => log.warn({ err }, 'assistant turn failed'))
  }

  // Return a VISITOR-side DTO to the caller — never leak the agent-only
  // visitorEmail back to the visitor in the send response.
  const conversationDTO = await conversationToDTO(txResult.conversation, 'visitor')
  return { conversation: conversationDTO, message: visitorMessage, created }
}

export interface StartAgentConversationInput {
  targetPrincipalId: PrincipalId
  content: string
  contentJson?: TiptapContent | null
  attachments?: ConversationAttachment[]
}

/**
 * Agent-initiated conversation with a portal user. The target becomes the
 * conversation's visitor side; the composing agent is auto-assigned and the
 * first message is agent-typed. The first message is ALWAYS emailed (the
 * recipient is by definition not in the thread), so the target must be an
 * identified portal user with a deliverable email — validated before any
 * write. Each compose creates a new conversation (no dedupe against open
 * threads).
 */
export async function startAgentConversation(
  input: StartAgentConversationInput,
  agent: ConversationAuthorInput,
  actor: Actor
): Promise<SendVisitorMessageResult> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)

  // Rich-composer doc (inline embeds/images): sanitized on write like the
  // agent-reply path, but no origin restriction — this message is always
  // agent-authored, never a visitor upload.
  const attachments = await resolveAttachments(input.attachments, {
    principalId: agent.principalId,
    canAttachAnyFile: true,
  })
  const safeContentJson = input.contentJson ? sanitizeTiptapContent(input.contentJson) : null
  // A text-less rich message is valid only when it carries an inline image or
  // a shared post; this label also backs the subject/preview/notification body.
  const fallbackLabel = richMessageFallbackLabel(safeContentJson)
  // resolveMessageContent derives a plaintext mirror from the doc when the
  // caller sent blank content alongside a text-bearing one.
  const content = validateContent(
    resolveMessageContent(input.content, safeContentJson),
    attachments.length > 0 || !!fallbackLabel
  )

  const [target] = await db
    .select({
      type: principal.type,
      role: principal.role,
      email: user.email,
      contactEmail: principal.contactEmail,
    })
    .from(principal)
    .leftJoin(user, eq(principal.userId, user.id))
    .where(eq(principal.id, input.targetPrincipalId))
    .limit(1)

  if (!target) {
    throw new NotFoundError('USER_NOT_FOUND', 'User not found')
  }
  if (isTeamMember(target.role)) {
    throw new ValidationError(
      'CANNOT_MESSAGE_TEAM',
      'Conversations can only be started with portal users, not team members'
    )
  }
  if (target.type !== 'user') {
    throw new ValidationError(
      'NOT_A_PORTAL_USER',
      'Conversations can only be started with identified portal users'
    )
  }
  // realEmail() filters the synthetic anonymous placeholder addresses — they
  // resolve but are not deliverable.
  if (!realEmail(resolveReplyRecipient(target, target.contactEmail, null))) {
    throw new ValidationError(
      'NO_DELIVERABLE_EMAIL',
      'This user has no email address to deliver the message to'
    )
  }

  const txResult = await db.transaction(async (tx) => {
    const [createdConv] = await tx
      .insert(conversations)
      .values({
        visitorPrincipalId: input.targetPrincipalId,
        channel: 'messenger',
        // The composer owns the thread from the start — it lands in "Mine".
        assignedAgentPrincipalId: agent.principalId,
        status: 'open',
        subject: preview(singleLineSubject(content) || fallbackLabel, attachments),
      })
      .returning()

    const [message] = await tx
      .insert(conversationMessages)
      .values({
        conversationId: createdConv.id,
        principalId: agent.principalId,
        senderType: 'agent',
        content,
        contentJson: safeContentJson,
        attachments: attachments.length > 0 ? attachments : null,
      })
      .returning()
    await linkFilesToMessage(tx, attachments, message!.id)

    const [updated] = await tx
      .update(conversations)
      .set({
        lastMessageAt: message.createdAt,
        lastMessagePreview: preview(content || fallbackLabel, attachments),
        // Composing counts as reading on the agent side.
        agentLastReadAt: message.createdAt,
        updatedAt: message.createdAt,
      })
      .where(eq(conversations.id, createdConv.id))
      .returning()

    return { conversation: updated, message }
  })

  const authored = await resolveAuthorAudiences(agent)
  const messageDTO = toMessageDTO(txResult.message, authored.supportAuthor)
  // Agent-side DTO for the inbox stream; publishConversationUpdate strips
  // agent-only fields from the visitor's copy.
  const agentDTO = await conversationToDTO(txResult.conversation, 'agent')
  await publishConversationUpdate(agentDTO.id, agentDTO)
  publishConversationMessage(
    txResult.conversation.id,
    { visitor: toMessageDTO(txResult.message, authored.customerAuthor), agent: messageDTO },
    { conversationUpdated: true },
    conversationScopeOf(txResult.conversation)
  )

  // Always email the first message — fire-and-forget; a delivery failure never
  // rolls back the conversation (it logs inside notifyConversationStarted).
  void notifyConversationStarted({
    conversationId: txResult.conversation.id,
    visitorPrincipalId: txResult.conversation.visitorPrincipalId,
    // Full text, not the truncated preview — notify derives its own excerpt.
    // Same fallback as sendAgentMessage: attachment-only opens have no
    // contentJson image node, so richMessageFallbackLabel is empty.
    content: content || preview(fallbackLabel, attachments),
    contentJson: safeContentJson,
    // The name the customer's thread shows: an API key shows as the team.
    agentName: authored.customerAuthor.displayName ?? 'Support',
    agentIsTeam: authored.shownAsTeam,
    messageId: txResult.message.id,
    attachments,
  })

  // Events carry the name the customer saw (a personal key shows its creator).
  const eventAuthor = withShownName(agent, authored.publicAuthor)
  void emitConversationCreated(actor, eventAuthor, txResult.conversation)
  // isFirstMessage only matters for a VISITOR message (the team bell's
  // anti-spam gate) — this is an agent-composed opening message, so false.
  void emitMessageCreated(actor, eventAuthor, txResult.message, txResult.conversation, false)

  return { conversation: agentDTO, message: messageDTO, created: true }
}

export interface SendAgentMessageOptions extends SystemCascadeOptions {
  /** Tell the customer about this message (email, or the conversation's own
   *  channel). Off only for a message the customer was told about another way:
   *  the opening message of a ticket a teammate filed for them, which the
   *  ticket's own confirmation email announces. */
  notifyCustomer?: boolean
  /** A ticket write already resolved the pair. Only a reply carries a
   *  ticket for the outbox, not an opening message or a tracker copy. */
  fromTicketThread?: boolean
  replyTicket?: Ticket
  /** A shared card (a post or ticket embed), not a reply, so it signals
   *  nothing on the ticket. */
  card?: boolean
  /** The composer's receipt for this send attempt (`replyReceiptKey`). A
   *  second send with the same key stores nothing and tells nobody: it returns
   *  the first send's message, marked `alreadySent`. */
  receiptKey?: string
}

/**
 * What an earlier send of this attempt stored, as the sender's inbox reads it
 * now. Null when no send of the attempt has committed. A caller passing a
 * `receiptKey` to `sendAgentMessage` asks this first, after its own visibility
 * check and before any costly work (translating the reply); `sendAgentMessage`
 * relies on its claim and reads the receipt only when that claim is lost.
 */
export async function findSentAgentReply(
  receiptKey: string,
  agent: ConversationAuthorInput
): Promise<SendAgentMessageResult | null> {
  const messageId = await sentReplyId(receiptKey)
  if (!messageId) return null
  const [row] = await db
    .select({ message: conversationMessages, conversation: conversations })
    .from(conversationMessages)
    .innerJoin(conversations, eq(conversations.id, conversationMessages.conversationId))
    .where(eq(conversationMessages.id, messageId))
    .limit(1)
  if (!row) return null
  const [authored, conversation] = await Promise.all([
    resolveAuthorAudiences(agent),
    conversationToDTO(row.conversation, 'agent'),
  ])
  const message = await enrichMessageForAgent(
    toMessageDTO(row.message, authored.supportAuthor),
    agent.principalId
  )
  return {
    conversation,
    message: {
      ...message,
      translatedFrom: row.message.metadata?.translatedFrom ?? null,
      channelDelivery: row.message.metadata?.channelDelivery ?? null,
    },
    alreadySent: true,
  }
}

/**
 * Agent reply. A person replying claims an unowned conversation; a service
 * principal (the assistant's cards, an API key) never does, so the
 * conversation stays in the unassigned queue for routing and the team.
 */
export async function sendAgentMessage(
  conversationId: ConversationId,
  rawContent: string,
  agent: ConversationAuthorInput,
  actor: Actor,
  rawAttachments?: ConversationAttachment[],
  contentJson?: TiptapContent | null,
  // P2-D.1 inbox translation: when the caller (sendAgentMessageFn) already
  // translated `rawContent` into the customer's language before calling this,
  // it passes the teammate's pre-translation original here so it lands on
  // the new message's own metadata (agent-only, never sent to the visitor).
  extraMetadata?: ConversationMessageMetadata,
  opts?: SendAgentMessageOptions
): Promise<SendAgentMessageResult> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  // A conversation the actor cannot see is NotFound before anything is
  // written, so the reply neither lands nor claims it.
  const visible = opts?.systemCascade
    ? null
    : await assertConversationVisible(conversationId, actor)

  // Every caller with a receipt has already read it (before translating, or
  // on the ticket side), so a retry that gets here is an overlapping send: the
  // claim in the transaction below stops it without a second read here.
  const receiptKey = opts?.receiptKey

  const attachments = await resolveAttachments(rawAttachments, {
    principalId: agent.principalId,
    canAttachAnyFile: true,
  })
  // Rich-composer doc (inline embeds/images): sanitized on write like the note
  // path, but no mention extraction — replies carry no team @-mentions.
  const safeContentJson = contentJson ? sanitizeTiptapContent(contentJson) : null
  // A text-less rich message is valid only when it carries an inline image or a
  // shared post; this label also backs the list preview + notification body. A
  // doc with neither (an empty doc) yields '' → treated as no content below.
  const fallbackLabel = richMessageFallbackLabel(safeContentJson)
  // A rich message can be embed/image-only (no text), so empty content is valid
  // when there are attachments OR a doc with a real content node.
  // resolveMessageContent derives a plaintext mirror from the doc when the
  // caller sent blank content alongside a text-bearing one.
  const content = validateContent(
    resolveMessageContent(rawContent, safeContentJson),
    attachments.length > 0 || !!fallbackLabel
  )

  // Read the sender, visitor and current assignee together. The transaction
  // still decides ownership from the conversation it actually writes.
  const profiles = await loadReplyProfiles([
    agent.principalId,
    visible?.visitorPrincipalId,
    visible?.assignedAgentPrincipalId,
  ])
  const authored = await resolveAuthorAudiences(agent, profiles.audiences)
  const ticketService =
    !opts?.fromTicketThread && !opts?.card
      ? await import('@/lib/server/domains/tickets/ticket-reply')
      : undefined
  const sendTx = db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .limit(1)
    if (!existing) {
      throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
    }

    // The owner as current work reads it: a removed teammate owns nothing, so
    // a reply claims their conversation like an unassigned one.
    const currentOwner =
      existing.assignedAgentPrincipalId === agent.principalId
        ? existing.assignedAgentPrincipalId
        : await currentOwnerOf(existing.assignedAgentPrincipalId, tx)

    const channelDelivery = isThreadAddressedChannel(existing.channel)
      ? pendingChannelDelivery(existing.channel)
      : undefined
    const metadata: ConversationMessageMetadata = {
      ...(extraMetadata ?? {}),
      ...(channelDelivery ? { channelDelivery } : {}),
    }

    const [message] = await tx
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId: agent.principalId,
        senderType: 'agent',
        content,
        contentJson: safeContentJson,
        attachments: attachments.length > 0 ? attachments : null,
        metadata: Object.keys(metadata).length > 0 ? metadata : null,
      })
      .returning()
    // An overlapping send of the same attempt committed first: this one stops
    // here and its insert rolls back.
    if (receiptKey) await claimReply(receiptKey, message!.id, tx)
    await linkFilesToMessage(tx, attachments, message!.id)

    const agentNextStatus = applyAgentReopenStatus(
      existing.status,
      getChannelDescriptor(existing.channel)?.reopenOnReply ?? 'always'
    )
    const owner =
      currentOwner ??
      (actor.principalType === 'service' ? existing.assignedAgentPrincipalId : agent.principalId)
    const [updated] = await tx
      .update(conversations)
      .set({
        lastMessageAt: message.createdAt,
        lastMessagePreview: preview(content || fallbackLabel, attachments),
        // Replying counts as reading. A person claims the conversation if
        // unassigned; a service principal is never a routing owner and leaves
        // the stored owner as it is.
        agentLastReadAt: message.createdAt,
        assignedAgentPrincipalId: owner,
        status: agentNextStatus,
        // A teammate reply answers the customer — the wait clock stops. (A
        // snoozed thread stays snoozed on ANY teammate reply: send-and-stay, per
        // applyAgentReopenStatus.)
        waitingSince: null,
        // Keep resolvedAt consistent with the new status (reopening clears it).
        resolvedAt: resolvedAtForStatus(agentNextStatus, message.createdAt),
        updatedAt: message.createdAt,
        // A teammate replying to a thread in Spam has judged it real: it
        // leaves Spam the same way Restore takes it out.
        ...(existing.endReason === 'spam' ? SPAM_MARKER_CLEARED : {}),
      })
      .where(eq(conversations.id, conversationId))
      .returning()

    // A retry with the same receipt returns the saved reply without running
    // this send again. All events must be durable when that receipt appears.
    const messageDTO = toMessageDTO(message, authored.supportAuthor)
    const pair = await ticketService?.pairedTicketForReply(tx, conversationId)
    const replyTicket = opts?.replyTicket ?? pair
    const claimed = currentOwner === null && owner !== existing.assignedAgentPrincipalId
    await writeEventsToOutbox(tx, async (collect) => {
      await emitMessageCreated(
        actor,
        withShownName(agent, authored.publicAuthor),
        message,
        updated,
        false,
        collect
      )
      if (claimed) {
        // Claiming the reply leaves the team unchanged.
        await emitConversationAssigned(
          actor,
          updated,
          existing.assignedAgentPrincipalId,
          updated.assignedTeamId ?? null,
          collect
        )
      }
      if (replyTicket) {
        const { emitTicketReplied } = await import('@/lib/server/domains/tickets/ticket.webhooks')
        await emitTicketReplied(actor, replyTicket, messageDTO, {
          collect,
          authorName: authored.publicAuthor.displayName ?? null,
        })
      }
    })
    return {
      messageDTO,
      conversation: updated,
      claimed,
      pairId: pair?.id,
      channelDelivery: message.metadata?.channelDelivery ?? null,
    }
  })
  const txResult = await sendTx.catch(async (error: unknown) => {
    if (!receiptKey || !(error instanceof ReplyAlreadySentError)) throw error
    return null
  })
  if (!txResult) {
    const sent = await findSentAgentReply(receiptKey!, agent)
    if (!sent) throw new ConflictError('REPLY_ALREADY_SENT', 'This reply was already sent')
    return sent
  }

  const { messageDTO, conversation, pairId } = txResult
  // A transfer can change the participants while a reply is being prepared.
  const { visitorPrincipalId, assignedAgentPrincipalId } = conversation
  const participants =
    profiles.audiences.has(visitorPrincipalId) &&
    (!assignedAgentPrincipalId || profiles.audiences.has(assignedAgentPrincipalId))
      ? profiles
      : undefined
  const conversationDTO = await afterReply(messageDTO.id, 'conversation details', () =>
    conversationToDTO(conversation, 'agent', participants)
  )
  // Never broadcast a partial conversation. The message can still reach both audiences.
  const conversationUpdated =
    conversationDTO &&
    (await afterReply(messageDTO.id, 'conversation update', async () => {
      await publishConversationUpdate(
        conversation.id,
        conversationDTO,
        txResult.claimed
          ? conversationScopeOf({ ...conversation, assignedAgentPrincipalId: null })
          : undefined,
        participants?.audiences
      )
      return true
    }))
  await afterReply(messageDTO.id, 'message publish', () =>
    publishConversationMessage(
      conversation.id,
      { visitor: { ...messageDTO, author: authored.customerAuthor }, agent: messageDTO },
      { conversationUpdated: !!conversationUpdated },
      conversationScopeOf(conversation)
    )
  )

  // P2-D.1: surface translatedFrom on the DTO returned to the sending agent,
  // and to every other agent's open thread, without leaking it to the visitor.
  // Shaped the same way enrichMessagesForAgent upgrades a base DTO; a message
  // just inserted this call has no reactions/flags/postSuggestion yet, so
  // those are known-empty rather than re-read from the DB.
  const agentMessageDTO: AgentConversationMessageDTO = {
    ...messageDTO,
    reactions: [],
    flaggedAt: null,
    postSuggestion: null,
    translatedFrom: extraMetadata?.translatedFrom ?? null,
    channelDelivery: txResult.channelDelivery,
  }
  if (agentMessageDTO.translatedFrom) {
    // Inbox channel ONLY (never the visitor's conversation channel, unlike
    // publishConversationEvent above) — mirrors message.actions.ts's
    // publishMessageUpdated pattern for agent-only message enrichment.
    await afterReply(messageDTO.id, 'translation publish', () =>
      publishAgentConversationEvent({
        kind: 'message_updated',
        conversationId: conversation.id,
        message: agentMessageDTO,
      })
    )
  }

  // A thread's delivery status can arrive as soon as notification starts.
  if (opts?.notifyCustomer !== false) {
    void afterReply(messageDTO.id, 'customer notification', () =>
      notifyAgentReply({
        conversationId: conversation.id,
        visitorPrincipalId,
        content: content || preview(fallbackLabel, attachments),
        contentJson: safeContentJson,
        agentName: authored.customerAuthor.displayName ?? 'Support',
        agentIsTeam: authored.shownAsTeam,
        capturedEmail: conversation.visitorEmail,
        channel: conversation.channel,
        messageId: messageDTO.id,
        attachments,
      })
    )
  }

  if (ticketService && pairId) {
    await ticketService.finishPairAgentReply(pairId, actor, messageDTO)
  }
  if (actor.principalType === 'user' && !opts?.card) {
    void afterReply(messageDTO.id, 'support try-out', async () => {
      const { markTriedForTestConversation } =
        await import('@/lib/server/domains/onboarding/try-it')
      await markTriedForTestConversation(visitorPrincipalId, 'supportReplied')
    })
  }

  return {
    conversation:
      conversationDTO ??
      toConversationDTO(
        conversation,
        profiles.authors.get(visitorPrincipalId) ?? fallbackAuthor(visitorPrincipalId),
        assignedAgentPrincipalId && !profiles.removedTeammates.has(assignedAgentPrincipalId)
          ? (profiles.authors.get(assignedAgentPrincipalId) ??
              fallbackAuthor(assignedAgentPrincipalId))
          : null,
        0,
        conversation.visitorEmail,
        [],
        conversation.endNote,
        conversation.snoozedUntil?.toISOString() ?? null,
        conversation.assignedTeamId,
        slaDtoFor(conversation),
        conversation.customAttributes as ConversationDTO['customAttributes'],
        translationStateFrom(conversation, null),
        conversation.spamReason as ConversationSpamFiledBy | null,
        false,
        conversation.csatComment
      ),
    message: agentMessageDTO,
  }
}

/**
 * Add an agent-only internal note. Never reaches the visitor: stored with
 * isInternal=true, published only to the agent inbox channel, excluded from
 * visitor read paths + unread counts, and it does not bump the visitor-facing
 * last-message preview. @mentions notify teammates.
 *
 * `metadata` is provenance carried onto the stored row, the same slot
 * `sendAgentMessage` takes: a note written on behalf of another thread records
 * where it came from there.
 */
export async function addAgentNote(
  conversationId: ConversationId,
  rawContent: string,
  agent: ConversationAuthorInput,
  actor: Actor,
  contentJson?: TiptapContent | null,
  attachments?: ConversationAttachment[],
  metadata?: ConversationMessageMetadata,
  onInserted?: (tx: Transaction) => Promise<void>
): Promise<SendAgentMessageResult> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  // Same write-side attachment gate as replies: trusted URL + size first,
  // then empty-content is allowed only when a validated attachment remains.
  const attachmentsValidated = await resolveAttachments(attachments, {
    principalId: agent.principalId,
    canAttachAnyFile: true,
  })
  const noteAttachments = attachmentsValidated.length > 0 ? attachmentsValidated : null
  const content = validateContent(rawContent, attachmentsValidated.length > 0)

  // Sanitize on write (Layer 1), like every other TipTap-doc path (comments,
  // posts, changelog). Drops disallowed nodes/attrs + caps depth, so a tampered
  // client can't store hostile JSON — and mentions are extracted from the same
  // clean tree below.
  const safeContentJson = contentJson ? sanitizeTiptapContent(contentJson) : null

  await loadConversationForWrite(conversationId, actor)
  // A queued workflow must commit the note, event and next step together.
  // Resolve the displayed author before opening that transaction.
  const queued = onInserted && { onInserted, author: await resolveAuthor(agent) }
  const message = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId: agent.principalId,
        senderType: 'agent',
        isInternal: true,
        content,
        // Rich doc (mention chips etc.); null for a plain-text note.
        contentJson: safeContentJson,
        // Image/file attachments on the note (agent-only, like the note itself).
        attachments: noteAttachments,
        metadata,
      })
      .returning()
    await linkFilesToMessage(tx, attachmentsValidated, inserted!.id)
    // Touch updatedAt only — internal notes don't change the visitor-facing
    // last-message preview/time.
    const touch = tx
      .update(conversations)
      .set({ updatedAt: inserted.createdAt })
      .where(eq(conversations.id, conversationId))
    if (queued) {
      const [current] = await touch.returning()
      await emitMessageNoteCreated(
        actor,
        withShownName(agent, queued.author),
        inserted,
        current,
        tx
      )
      await queued.onInserted(tx)
    } else {
      await touch
    }
    return inserted
  })

  // A note is always agent-only content (isInternal=true, inbox-channel-only
  // broadcast below), so its DTO is shaped as an AgentConversationMessageDTO
  // like sendAgentMessage's — a fresh note has no reactions/flags/suggestion/
  // translation yet, so those are known-empty rather than re-read from the DB.
  const noteAuthor = queued?.author ?? (await resolveAuthor(agent))
  const messageDTO: AgentConversationMessageDTO = {
    ...toMessageDTO(message, noteAuthor),
    reactions: [],
    flaggedAt: null,
    postSuggestion: null,
    translatedFrom: null,
  }

  // Persist @-mentions from the note doc + alert the mentioned teammates BEFORE
  // announcing the note: the inbox event makes every agent's Mentions view
  // refetch, so the rows must already exist or the new mention is missed until
  // the next poll. The doc is the single source of truth for who was mentioned
  // (the picker writes principal ids into mention nodes), validated server-side
  // in the sync. The sync is DB-only + non-throwing, so awaiting it can't fail
  // the note send and adds only a few ms (no email/network like the reply path).
  await syncConversationMessageMentions({
    conversationMessageId: message.id,
    conversationId,
    mentionedIds: extractMentions(safeContentJson),
    authorPrincipalId: agent.principalId,
    authorName: noteAuthor.displayName ?? agent.displayName ?? 'A teammate',
    content,
    contentJson: safeContentJson,
  })

  // Agent inbox only — the visitor's conversation channel never receives it.
  publishAgentConversationEvent({ kind: 'message', conversationId, message: messageDTO })

  // Reload so the published DTO reflects current status/assignment rather
  // than the pre-write snapshot (the admin client replaces its cached
  // conversation with this payload).
  const noteConversation = await loadConversationOr404(conversationId)
  const conversationDTO = await conversationToDTO(noteConversation, 'agent')
  if (!queued) {
    void emitMessageNoteCreated(actor, withShownName(agent, noteAuthor), message, noteConversation)
  }
  return { conversation: conversationDTO, message: messageDTO }
}

/** Agent action: set a conversation's status (open / snoozed / closed). */
export async function setConversationStatus(
  conversationId: ConversationId,
  status: ConversationStatus,
  actor: Actor,
  attribution?: SystemNoticeAttribution & ConversationStatusOrigin,
  lifecycle?: 'closed' | 'auto_closed',
  opts?: SystemCascadeOptions & { beforeClose?: (tx: Transaction) => Promise<void> }
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const { previous, updated } = await db.transaction(async (tx) => {
    const existing = await loadConversationForWrite(conversationId, actor, opts, tx)
    if (status === 'closed') await opts?.beforeClose?.(tx)
    const previous = existing.status
    const now = new Date()
    const [updated] = await tx
      .update(conversations)
      // Stamp resolvedAt on close, clear it on any reopen. Setting status through
      // this plain control always clears the snooze timer — a timed snooze goes
      // through snoozeConversation; 'snoozed' here means "until the customer replies".
      .set({
        status,
        snoozedUntil: null,
        resolvedAt: resolvedAtForStatus(status, now),
        updatedAt: now,
        // Reopening (or snoozing) a thread in Spam takes it out of Spam, the
        // same way Restore does. Closing it again leaves the marker alone.
        ...(status !== 'closed' && existing.endReason === 'spam' ? SPAM_MARKER_CLEARED : {}),
      })
      .where(eq(conversations.id, conversationId))
      .returning()
    if (updated.status !== previous) {
      // A confirmed close must stop waiting workflows even after a restart.
      await emitConversationStatusChanged(actor, updated, previous, attribution, tx)
    }
    return { previous, updated }
  })
  // Mark the lifecycle change in the transcript for both sides (author-less).
  const closeCopy = channelCloseSystemCopy(updated.channel)
  if (status !== previous) {
    if (status === 'closed') {
      await emitSystemMessage(
        conversationId,
        closeCopy.ended,
        { kind: 'chat_ended' },
        { workflowName: attribution?.workflowName }
      )
    } else if (previous === 'closed') {
      await emitSystemMessage(
        conversationId,
        closeCopy.reopened,
        { kind: 'chat_reopened' },
        { workflowName: attribution?.workflowName }
      )
    }
  }
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  // AI attribute classification (AI-ATTRIBUTES-PARITY-SPEC.md Phase 1,
  // detectOnClose): the teammate-close moment, only for a REAL teammate
  // (principalType 'user') — never Quackback AI's own end_conversation tool or a
  // workflow's `close` action, both of which also call this same function
  // but with a bounded service actor and have their own dedicated
  // classification hooks (assistant_closed / handoff). Fire-and-forget: the
  // classifier is flag-gated and never throws on its own, and the extra
  // catch here is defense in depth so a failure can never affect the close.
  if (status === 'closed' && previous !== 'closed') {
    void import('@/lib/server/domains/channels')
      .then(({ requireChannelAdapter }) =>
        requireChannelAdapter(updated.channel).deliverLifecycleEvent(lifecycle ?? 'closed', {
          conversationId,
          closerPrincipalId: actor.principalId,
        })
      )
      .catch((err) => {
        log.warn({ err, conversationId }, 'conversation close lifecycle delivery failed')
      })
  } else if (status === 'open' && previous === 'closed') {
    void import('@/lib/server/domains/channels')
      .then(({ requireChannelAdapter }) =>
        requireChannelAdapter(updated.channel).deliverLifecycleEvent('reopened', {
          conversationId,
          closerPrincipalId: actor.principalId,
        })
      )
      .catch((err) => {
        log.warn({ err, conversationId }, 'conversation reopen lifecycle delivery failed')
      })
  }
  if (status === 'closed' && previous !== 'closed' && actor.principalType === 'user') {
    void classifyConversationAttributes(conversationId, { trigger: 'teammate_close' }).catch(
      (err) => {
        log.warn({ err, conversationId }, 'teammate-close attribute classification failed')
      }
    )
  }
  return updated
}

/**
 * Agent action: snooze a conversation until `until` (a wake time), or until the
 * customer next replies when `until` is null. Snoozing is a queue discipline —
 * it never notifies the customer; its transcript notice is an internal,
 * team-only system event. Publishes the same inbox/realtime update a
 * manual status change does so every agent's list reflects it immediately.
 */
export async function snoozeConversation(
  conversationId: ConversationId,
  until: Date | null,
  actor: Actor,
  opts?: SystemCascadeOptions
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const existing = await loadConversationForWrite(conversationId, actor, opts)
  const previous = existing.status
  const now = new Date()
  const [updated] = await db
    .update(conversations)
    // Snoozing is never a resolution — clear resolvedAt if it was set (a closed
    // thread snoozed back into the queue).
    .set({ status: 'snoozed', snoozedUntil: until, resolvedAt: null, updatedAt: now })
    .where(eq(conversations.id, conversationId))
    .returning()
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  await emitSnoozeSystemMessage(conversationId, actor.principalId, until)
  if (updated.status !== previous) {
    void emitConversationStatusChanged(actor, updated, previous)
  }
  return updated
}

/**
 * Wake every snoozed conversation whose timer has elapsed: reopen it (status
 * 'open', timer cleared), leaving assignment untouched and running no routing.
 * Publishes the same inbox update + status_changed webhook a manual reopen does.
 * Driven by the snooze-sweep queue (system actor); returns the count woken.
 */
export async function sweepDueSnoozedConversations(
  now: Date = new Date()
): Promise<{ woken: number }> {
  // `now` decides which timers are due; the row is stamped with the wall clock
  // either way, so a run "as of" a later time never writes a future updatedAt.
  const due = await db
    .update(conversations)
    .set({ status: 'open', snoozedUntil: null, updatedAt: new Date() })
    .where(
      and(
        eq(conversations.status, 'snoozed'),
        isNotNull(conversations.snoozedUntil),
        lte(conversations.snoozedUntil, now)
      )
    )
    .returning()
  const actor = systemActor()
  await Promise.all(
    due.map(async (conversation) => {
      const dto = await conversationToDTO(conversation, 'agent')
      await publishConversationUpdate(conversation.id, dto)
      void emitConversationStatusChanged(actor, conversation, 'snoozed')
    })
  )
  return { woken: due.length }
}

/** Max length of the optional free-text end-note (mirrors csatComment). */
const MAX_END_NOTE_LENGTH = 2000

/**
 * Agent action: end a conversation with a reason + optional note. Closes the
 * thread (status='closed', stamps resolvedAt) and records WHY, so resolution-
 * rate reporting has a real outcome to count. Mirrors the close path in
 * setConversationStatus — posts the 'Conversation ended' system notice (only on a real
 * close, so re-ending an already-closed thread doesn't spam it) and publishes
 * the conversation update so the widget reflects the close over SSE. Returns the
 * updated agent-side DTO so the caller can show the outcome without a refetch.
 */
export async function endConversation(
  conversationId: ConversationId,
  reason: ConversationEndReason,
  note: string | null | undefined,
  actor: Actor
): Promise<ConversationDTO> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const existing = await loadConversationForWrite(conversationId, actor)
  const previous = existing.status
  const now = new Date()
  const endNote = note?.trim() ? note.trim().slice(0, MAX_END_NOTE_LENGTH) : null
  const [updated] = await db
    .update(conversations)
    .set({
      status: 'closed',
      resolvedAt: now,
      endReason: reason,
      endNote,
      // An agent's own spam filing is 'manual'; any other end clears a stale
      // marker (a re-ended thread is a new human decision).
      spamReason: reason === 'spam' ? 'manual' : null,
      updatedAt: now,
    })
    .where(eq(conversations.id, conversationId))
    .returning()
  // Mark the close in the transcript for both sides — but only on a real
  // open/pending → closed transition, mirroring setConversationStatus.
  if (previous !== 'closed') {
    await emitSystemMessage(conversationId, channelCloseSystemCopy(updated.channel).ended, {
      kind: 'chat_ended',
    })
  }
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  if (previous !== 'closed') {
    void emitConversationStatusChanged(actor, updated, previous)
    void import('@/lib/server/domains/channels')
      .then(({ requireChannelAdapter }) =>
        requireChannelAdapter(updated.channel).deliverLifecycleEvent('closed', {
          conversationId,
          closerPrincipalId: actor.principalId,
        })
      )
      .catch((err) => {
        log.warn({ err, conversationId }, 'conversation end lifecycle delivery failed')
      })
  }
  return dto
}

/**
 * Agent action: restore a spam-ended conversation to the open queue. The
 * inverse of ending with reason 'spam': the thread reopens and the spam
 * marker (endReason/endNote/resolvedAt) is fully cleared, so the conversation
 * rejoins every triage list and counts in resolution reporting like any
 * reopened thread. Only a conversation currently marked spam may be restored
 * — anything else is a caller bug, rejected loud rather than silently
 * reopened. Publishes the same inbox/realtime update an end does so every
 * agent's list reflects it immediately.
 */
export async function restoreConversationFromSpam(
  conversationId: ConversationId,
  actor: Actor
): Promise<ConversationDTO> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const existing = await loadConversationForWrite(conversationId, actor)
  if (existing.endReason !== 'spam') {
    throw new ValidationError('VALIDATION_ERROR', 'Conversation is not marked as spam')
  }
  const now = new Date()
  const [updated] = await db
    .update(conversations)
    .set({
      status: 'open',
      resolvedAt: null,
      ...SPAM_MARKER_CLEARED,
      ...(existing.inboundRoutingHeld ? { inboundRoutingHeld: false, waitingSince: now } : {}),
      updatedAt: now,
    })
    .where(and(eq(conversations.id, conversationId), eq(conversations.endReason, 'spam')))
    .returning()
  if (!updated) throw new ValidationError('VALIDATION_ERROR', 'Conversation is not marked as spam')
  // Team-only marker: the customer already saw the thread end; the restore is
  // an inbox-hygiene event, not a customer-facing lifecycle change.
  await emitSystemMessage(conversationId, 'Conversation restored from spam', undefined, {
    internal: true,
  })
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  void emitConversationStatusChanged(actor, updated, existing.status)
  if (
    existing.inboundRoutingHeld &&
    updated.inboundAddress &&
    !updated.assignedTeamId &&
    !updated.assignedAgentPrincipalId
  ) {
    // Only a first release can consume this flag. Do not replay webhooks,
    // autoresponders or arbitrary actions on previously quarantined content.
    try {
      const { dispatchWorkflowTrigger } = await import('../workflows/dispatcher')
      await dispatchWorkflowTrigger(
        {
          triggerType: 'conversation.created',
          conversationId,
          actorType: actor.principalType,
          subjectPrincipalId: updated.visitorPrincipalId,
          message: null,
        },
        { releasedEmail: true }
      )
      await routeAfterWorkflows(conversationId, 'email')
    } catch (err) {
      log.warn({ err, conversationId }, 'Could not assign released email')
      return dto
    }
    // Routing can move the conversation out of the restoring agent's scope.
    // In that case return only the restore they just performed.
    const visible = await assertConversationVisible(conversationId, actor).catch((err) => {
      if (err instanceof NotFoundError) return null
      throw err
    })
    if (visible) return conversationToDTO(visible, 'agent')
  }
  return dto
}

/**
 * Spam-filter action: file a freshly created conversation as spam. Unlike
 * endConversation this is system-initiated and quiet on the customer side —
 * no 'Conversation ended' notice reaches the (presumed abusive) sender, only
 * a team-only marker records the filing. Only a live, not-yet-ended thread is
 * filed: an agent who already closed or ended the conversation has made a
 * human decision the filter must not overwrite. Returns whether the filing
 * happened, so the caller can tell a real filing from a skipped one.
 */
export async function autoFileConversationAsSpam(
  conversationId: ConversationId,
  filedBy: ConversationSpamFiledBy = 'ai_classifier'
): Promise<boolean> {
  const existing = await loadConversationOr404(conversationId)
  if (existing.status === 'closed' || existing.endReason !== null) return false
  const now = new Date()
  const [updated] = await db
    .update(conversations)
    .set({
      status: 'closed',
      resolvedAt: now,
      endReason: 'spam',
      endNote: `Auto-filed by the spam filter (${CONVERSATION_SPAM_FILED_BY_LABELS[filedBy]})`,
      spamReason: filedBy,
      updatedAt: now,
    })
    .where(eq(conversations.id, conversationId))
    .returning()
  await emitSystemMessage(conversationId, 'Conversation auto-filed as spam', undefined, {
    internal: true,
  })
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  void emitConversationStatusChanged(systemActor(), updated, existing.status)
  log.info({ conversation_id: conversationId }, 'conversation auto-filed as spam')
  return true
}

/**
 * Agent action: permanently delete a spam-ended conversation. Hard delete —
 * every child row (messages, participants, summaries, assignments, …) goes
 * with it through the FK cascades, so this is irreversible by design: it
 * exists for the Spam view's "delete forever", and only a conversation still
 * marked spam may be deleted through it. A live or merely-closed thread is
 * rejected loud — inbox hygiene never destroys a real customer thread.
 */
export async function deleteConversationPermanently(
  conversationId: ConversationId,
  actor: Actor
): Promise<void> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const existing = await loadConversationForWrite(conversationId, actor)
  if (existing.endReason !== 'spam') {
    throw new ValidationError('VALIDATION_ERROR', 'Conversation is not marked as spam')
  }
  await db.delete(conversations).where(eq(conversations.id, conversationId))
  // The owner and team read before the delete, so every inbox that held the
  // row drops it now.
  publishInboxRemoval({ kind: 'conversation', id: conversationId }, conversationScopeOf(existing))
  log.info({ conversation_id: conversationId }, 'conversation permanently deleted')
}

/**
 * Attribution for a system notice posted by automation: the name of the
 * workflow whose run fired the action. Threaded from the workflow engine
 * through the conversation-write seams into the stored systemEvent, so the
 * rendered notice names the firing workflow. Undefined for a manual action.
 */
export interface SystemNoticeAttribution {
  workflowName?: string
}

/**
 * Insert + broadcast an author-less 'system' status event (chat ended/reopened,
 * ticket created, assignment, …). It carries senderType 'system' with no
 * principal, so it renders as a centered notice, never counts as unread, and
 * does not bump the conversation's last-message preview.
 * Best-effort: a failure here must not undo the action that already landed.
 * Exported so sibling domains (e.g. the create-ticket flow's conversation
 * announcement) can post the same shape without duplicating the insert +
 * publish plumbing.
 *
 * `internal: true` makes the event team-only for the events the customer has
 * no business hearing about (an internal task spun off their conversation, an
 * assignment, a priority change, a snooze):
 * the row is stored `isInternal`, which every visitor read path filters, and
 * the broadcast goes to the agent inbox channel ONLY — the same two-part rule
 * `addAgentNote` follows, since channel separation and the read filter each
 * cover a path the other does not.
 *
 * `workflowName` attributes the notice to the workflow whose run posted it;
 * it rides the structured event (never the free-text content) so every client
 * localizes the attribution the same way.
 */
export async function emitSystemMessage(
  conversationId: ConversationId,
  content: string,
  systemEvent?: ConversationSystemEvent,
  opts?: { internal?: boolean; workflowName?: string }
): Promise<void> {
  const internal = opts?.internal === true
  const attributedEvent = systemEvent
    ? withWorkflowAttribution(systemEvent, opts?.workflowName)
    : systemEvent
  try {
    const [message] = await db
      .insert(conversationMessages)
      .values({
        conversationId,
        // Author-less: a system event isn't sent by a person.
        principalId: null,
        senderType: 'system',
        content,
        isInternal: internal,
        // The structured event lets clients localize the notice; `content` stays
        // as the stored (English) fallback for legacy rows / unknown kinds.
        metadata: attributedEvent ? { systemEvent: attributedEvent } : null,
      })
      .returning()
    const messageDTO = toMessageDTO(message, null)
    const event = { kind: 'message' as const, conversationId, message: messageDTO }
    if (internal) {
      publishAgentConversationEvent(event)
    } else {
      publishConversationEvent(conversationId, event)
    }
  } catch (err) {
    log.warn({ err }, 'emit system message failed')
  }
}

/**
 * "Conversation assigned to <agent>" status event (best-effort, author-less,
 * internal): who on the team holds the conversation is inbox state, not
 * correspondence, so the row is stored isInternal and broadcast to the agent
 * channel only. Customer reads also hide legacy public rows of this kind.
 */
async function emitAssignmentSystemMessage(
  conversationId: ConversationId,
  agentPrincipalId: PrincipalId,
  attribution?: SystemNoticeAttribution
): Promise<void> {
  let name = 'an agent'
  try {
    const [agent] = await db
      .select({ displayName: principal.displayName })
      .from(principal)
      .where(eq(principal.id, agentPrincipalId))
      .limit(1)
    name = agent?.displayName ?? name
  } catch {
    // Fall back to the generic name; the notice still posts.
  }
  await emitSystemMessage(
    conversationId,
    `Conversation assigned to ${name}`,
    {
      kind: 'assigned',
      agentName: name,
    },
    { internal: true, workflowName: attribution?.workflowName }
  )
}

/** "Conversation assigned to the <team> team" status event (author-less,
 *  internal, like the agent notice above). */
async function emitTeamAssignmentSystemMessage(
  conversationId: ConversationId,
  teamName: string
): Promise<void> {
  await emitSystemMessage(
    conversationId,
    `Conversation assigned to the ${teamName} team`,
    { kind: 'team_assigned', teamName },
    { internal: true }
  )
}

/** Actor display name for a team-only status event; generic fallback for a
 *  principal-less actor (system sweep) or a failed lookup (the notice must
 *  still post). */
async function resolveEventActorName(actorPrincipalId: PrincipalId | null): Promise<string> {
  if (!actorPrincipalId) return 'An agent'
  try {
    const [agent] = await db
      .select({ displayName: principal.displayName })
      .from(principal)
      .where(eq(principal.id, actorPrincipalId))
      .limit(1)
    return agent?.displayName ?? 'An agent'
  } catch {
    return 'An agent'
  }
}

/**
 * "<name> changed the priority to <priority>" status event (author-less,
 * internal): priority is team-side triage state the visitor never sees, so
 * the row is stored isInternal and broadcast to the agent channel only.
 */
async function emitPriorityChangeSystemMessage(
  conversationId: ConversationId,
  actorPrincipalId: PrincipalId | null,
  priority: ConversationPriority
): Promise<void> {
  const name = await resolveEventActorName(actorPrincipalId)
  await emitSystemMessage(
    conversationId,
    `${name} changed the priority to ${priority}`,
    { kind: 'priority_changed', priority, agentName: name },
    { internal: true }
  )
}

/**
 * "<name> snoozed the conversation …" status event (author-less, internal):
 * snoozing is a queue discipline the visitor never sees (the docstring on
 * snoozeConversation), so the row is stored isInternal and broadcast to the
 * agent channel only.
 */
async function emitSnoozeSystemMessage(
  conversationId: ConversationId,
  actorPrincipalId: PrincipalId | null,
  until: Date | null
): Promise<void> {
  const name = await resolveEventActorName(actorPrincipalId)
  const content = until
    ? `${name} snoozed the conversation until ${until.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
    : `${name} snoozed the conversation until the customer replies`
  await emitSystemMessage(
    conversationId,
    content,
    { kind: 'snoozed', agentName: name },
    { internal: true }
  )
}

/**
 * Auto-assign a currently-unassigned conversation to an active agent via the
 * routing strategy, announce it, and broadcast the update. Shared by new-
 * conversation routing and offline re-queue. Returns the assigned agent id, or
 * null when routing declines (disabled / nobody active) or the row was claimed
 * concurrently — the caller then leaves it in the unassigned queue.
 */
/**
 * Put a conversation opened outside the visitor-message path (a cold inbound
 * email) in the team inbox live: the agent-side conversation, then its first
 * message, as the widget start publishes them. Routing may then assign it and
 * publish its own update; without this, a conversation routing leaves in the
 * Unassigned queue would appear only on a refresh.
 */
export async function publishConversationStarted(
  conversation: Conversation,
  message: ConversationMessage,
  author: ConversationAuthorInput
): Promise<void> {
  const authored = await resolveAuthorAudiences(author)
  const agentDTO = await conversationToDTO(conversation, 'agent')
  await publishConversationUpdate(agentDTO.id, agentDTO)
  publishConversationMessage(
    conversation.id,
    {
      visitor: toMessageDTO(message, authored.customerAuthor),
      agent: toMessageDTO(message, authored.supportAuthor),
    },
    { conversationUpdated: true },
    conversationScopeOf(conversation)
  )
}

/** A team with manual distribution intentionally has no individual owner.
 * Reload after the workflow run, including on retry, before using the
 * workspace fallback. The update below repeats the check against races. */
export async function routeAfterWorkflows(
  id: ConversationId,
  source: 'email' | 'handoff'
): Promise<void> {
  const [conversation] = await db
    .select()
    .from(conversations)
    .where(eq(conversations.id, id))
    .limit(1)
  if (
    !conversation ||
    (source === 'email' && conversation.channel !== 'email') ||
    conversation.status !== 'open' ||
    conversation.assignedTeamId ||
    conversation.assignedAgentPrincipalId
  )
    return
  await assignRoutedConversation(conversation, { fallback: true })
}

/** Best-effort auto-assign for any channel's new-conversation path. */
export async function routeUnassignedConversation(
  conversation: Conversation
): Promise<PrincipalId | null> {
  const owner = await currentOwnerOf(conversation.assignedAgentPrincipalId)
  if (owner) return owner
  return assignRoutedConversation(conversation)
}

/**
 * The published update names the conversation's owner and team before the
 * claim, so every inbox that held it and no longer does gets its removal. By
 * default that is the row as passed, still unassigned (the Unassigned queue a
 * scoped teammate sees). A caller that cleared the assignee just before
 * routing (the offline requeue) passes the owner it cleared instead, so the
 * teammate who lost the conversation gets the removal.
 */
async function assignRoutedConversation(
  conversation: Conversation,
  {
    prev = conversationScopeOf(conversation),
    fallback,
  }: { prev?: ScopedRow; fallback?: boolean } = {}
): Promise<PrincipalId | null> {
  // Test threads belong to the teammate trying them out; they never take a
  // colleague's routing slot.
  if (await testOwnerOf(conversation.visitorPrincipalId)) return null
  const { routeConversation } = await import('./routing')
  const { assignedPrincipalId } = await routeConversation(conversation)
  if (!assignedPrincipalId) return null
  // Atomic claim: only assign while it still has no owner (none, or a
  // removed teammate), so concurrent routing (a racing first message, or two
  // agents going offline) can't double-assign.
  const [assigned] = await db
    .update(conversations)
    .set({ assignedAgentPrincipalId: assignedPrincipalId, updatedAt: new Date() })
    .where(
      and(
        eq(conversations.id, conversation.id),
        fallback || (conversation.channel === 'email' && !conversation.assignedTeamId)
          ? and(isNull(conversations.assignedTeamId), eq(conversations.status, 'open'))
          : undefined,
        hasNoCurrentOwnerSql(conversations.assignedAgentPrincipalId)
      )
    )
    .returning()
  if (!assigned) return null
  await emitAssignmentSystemMessage(assigned.id, assignedPrincipalId)
  await publishConversationUpdate(assigned.id, await conversationToDTO(assigned, 'agent'), prev)
  // Auto-routing only ever touches the agent column — the team side reports
  // no change (still-current value as its own "previous").
  void emitConversationAssigned(systemActor(), assigned, null, assigned.assignedTeamId ?? null)
  return assignedPrincipalId
}

/** A retry that sees the same owner is a no-op. The assignment event
 * must therefore be durable before the new owner can be observed. */
async function recordAssignment(
  tx: Transaction,
  actor: Actor,
  existing: Conversation,
  updated: Conversation
) {
  await writeEventsToOutbox(tx, (collect) =>
    emitConversationAssigned(
      actor,
      updated,
      existing.assignedAgentPrincipalId,
      existing.assignedTeamId ?? null,
      collect
    )
  )
}

/** Agent action: (re)assign a conversation, or pass null to unassign. */
export async function assignConversation(
  conversationId: ConversationId,
  agentPrincipalId: PrincipalId | null,
  actor: Actor,
  attribution?: SystemNoticeAttribution,
  opts?: SystemCascadeOptions & { expectedAgentId?: PrincipalId | null; unlessClosed?: boolean }
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const checkAssignee = agentPrincipalId
    ? await prepareConversationAssignee(agentPrincipalId, actor)
    : null
  const { existing, updated, wake } = await db.transaction(async (tx) => {
    const existing = await loadConversationForWrite(conversationId, actor, opts, tx)

    if (opts?.unlessClosed && existing.status === 'closed') return { existing }
    if (
      opts?.expectedAgentId !== undefined &&
      opts.expectedAgentId !== existing.assignedAgentPrincipalId
    )
      return { existing }
    // Re-selecting the current assignee (or unassigning an unassigned thread) is
    // a no-op: no system message, no events, no triage-wake.
    if ((existing.assignedAgentPrincipalId ?? null) === agentPrincipalId) return { existing }
    if (checkAssignee) await checkAssignee(tx)
    // A non-assignee (re)assigning a snoozed thread wakes it into the open queue.
    const wake = shouldWakeSnoozedOnTriage(
      existing.status,
      actor.principalId,
      existing.assignedAgentPrincipalId
    )
    const [row] = await tx
      .update(conversations)
      .set({
        assignedAgentPrincipalId: agentPrincipalId,
        ...(wake ? { status: 'open' as const, snoozedUntil: null } : {}),
        updatedAt: new Date(),
      })
      .where(eq(conversations.id, conversationId))
      .returning()
    await recordAssignment(tx, actor, existing, row)
    return { existing, updated: row, wake }
  })
  if (!updated) return existing
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto, conversationScopeOf(existing))
  if (agentPrincipalId) {
    await emitAssignmentSystemMessage(conversationId, agentPrincipalId, attribution)
  }
  if (wake) void emitConversationStatusChanged(actor, updated, existing.status)
  return updated
}

class RotationWriteError extends Error {}

/**
 * Agent action: assign a conversation to a team, or pass null to clear the team
 * assignment. Independent of the agent assignee (§4.12): this never touches the
 * agent column except when the team's assignment_method distributes the
 * conversation to a specific online member (round_robin / balanced), which sets
 * that member as the assignee. Triage-wake matches assignConversation: a
 * non-assignee touching a snoozed thread wakes it.
 */
export async function assignTeam(
  conversationId: ConversationId,
  teamId: TeamId | null,
  actor: Actor,
  attribution?: SystemNoticeAttribution,
  opts?: SystemCascadeOptions & {
    onlyIfUnassigned?: boolean
    onlyIfNoTeam?: boolean
    teamWatch?: TeamWatch
    unlessClosed?: boolean
    expectedTeamId?: TeamId | null
    expectedAgentId?: PrincipalId | null
    keepAgent?: boolean
    onDistributed?: (id: PrincipalId) => void
  }
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  async function skip(tx: Transaction, current: Conversation) {
    if (opts?.teamWatch?.afterWait) {
      const reason = await teamSkipReason(tx, current, opts.teamWatch, !!opts.onlyIfNoTeam)
      if (reason) {
        opts.teamWatch.onSkip(reason)
        return true
      }
    } else if (opts?.onlyIfNoTeam && current.assignedTeamId) return true
    if ((current.assignedTeamId ?? null) === teamId) return true
    if (opts?.unlessClosed && current.status === 'closed') return true
    if (
      opts?.onlyIfUnassigned &&
      (current.status !== 'open' || current.assignedTeamId || current.assignedAgentPrincipalId)
    )
      return true
    return opts?.expectedTeamId !== undefined && opts.expectedTeamId !== current.assignedTeamId
  }

  // Picking a member can involve presence and other connections. Check
  // access first, then release the lock while preparing a tentative pick.
  let team: Team | null = null
  let distributedAgentId: PrincipalId | null = null
  if (teamId) {
    const { existing, skipped } = await db.transaction(async (tx) => {
      const current = await loadConversationForWrite(conversationId, actor, opts, tx)
      return { existing: current, skipped: await skip(tx, current) }
    })
    if (skipped) return existing
    team = await getTeam(teamId)
    if (
      !opts?.keepAgent &&
      (opts?.expectedAgentId === undefined ||
        existing.assignedAgentPrincipalId === opts.expectedAgentId)
    ) {
      const { distributeToTeamMember } = await import('./routing')
      distributedAgentId = await distributeToTeamMember(team)
    }
  }

  const commit = (pick: PrincipalId | null) =>
    db.transaction(async (tx) => {
      const existing = await loadConversationForWrite(conversationId, actor, opts, tx)
      if (
        (await skip(tx, existing)) ||
        (pick &&
          opts?.expectedAgentId !== undefined &&
          opts.expectedAgentId !== existing.assignedAgentPrincipalId)
      )
        return { existing }

      const wake = shouldWakeSnoozedOnTriage(
        existing.status,
        actor.principalId,
        existing.assignedAgentPrincipalId
      )
      const [row] = await tx
        .update(conversations)
        .set({
          assignedTeamId: teamId,
          // Distribution sets an assignee; a null pick leaves the agent untouched
          // (assigning a team never clears the existing agent).
          ...(pick ? { assignedAgentPrincipalId: pick } : {}),
          ...(wake ? { status: 'open' as const, snoozedUntil: null } : {}),
          updatedAt: new Date(),
        })
        .where(eq(conversations.id, conversationId))
        .returning()
      if (pick && team?.assignmentMethod === 'round_robin') {
        try {
          await setRoundRobinCursor(team.id, pick, tx)
        } catch (cause) {
          throw new RotationWriteError('Round-robin cursor write failed', { cause })
        }
      }
      await recordAssignment(tx, actor, existing, row)
      await recordTeamChange(tx, row, opts?.teamWatch?.runId)
      return { existing, updated: row, wake }
    })
  // Preserve the team-only fallback. Only a cursor failure can take
  // this path, after the attempted assignment has rolled back.
  const { existing, updated, wake } = await commit(distributedAgentId).catch((err: unknown) => {
    if (!(err instanceof RotationWriteError)) throw err
    log.warn({ err: err.cause, team_id: teamId }, 'team distribution failed')
    distributedAgentId = null
    return commit(null)
  })
  if (!updated) return existing

  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto, conversationScopeOf(existing))

  if (team) {
    await emitTeamAssignmentSystemMessage(conversationId, team.name)
  }
  if (distributedAgentId) opts?.onDistributed?.(distributedAgentId)
  if (distributedAgentId && distributedAgentId !== existing.assignedAgentPrincipalId) {
    await emitAssignmentSystemMessage(conversationId, distributedAgentId, attribution)
  }

  if (wake) void emitConversationStatusChanged(actor, updated, existing.status)
  return updated
}

/**
 * Free an offline agent's unanswered conversations (see shouldRequeueOnAgentOffline
 * for the rule) and re-route each to another active agent; any that can't be
 * routed stay in the unassigned queue. Called when an agent's last live stream
 * closes. Only while conversation routing is on: with it off nothing would
 * hand the work on, so the agent keeps what they hold (an unreadable setting
 * counts as off). Best-effort + system-driven (no actor): a failure must not
 * break stream teardown, and the work is idempotent.
 */
export async function requeueUnansweredOnAgentOffline(
  agentPrincipalId: PrincipalId
): Promise<void> {
  try {
    const { getConversationRouting } =
      await import('@/lib/server/domains/settings/settings.conversation-routing')
    if (!(await getConversationRouting()).enabled) return

    // A test thread stays with the teammate who owns it, online or not.
    const assigned = await db
      .select({ id: conversations.id, status: conversations.status })
      .from(conversations)
      .where(
        and(
          eq(conversations.assignedAgentPrincipalId, agentPrincipalId),
          notTestPrincipal(conversations.visitorPrincipalId)
        )
      )
    if (assigned.length === 0) return

    // Which of those threads have a real, visitor-facing agent reply (so they
    // stay assigned). Internal notes and soft-deleted messages don't count — a
    // private note or a since-deleted reply must not mask an unanswered conversation.
    const answered = await db
      .selectDistinct({ id: conversationMessages.conversationId })
      .from(conversationMessages)
      .where(
        and(
          inArray(
            conversationMessages.conversationId,
            assigned.map((c) => c.id)
          ),
          eq(conversationMessages.senderType, 'agent'),
          eq(conversationMessages.isInternal, false),
          isNull(conversationMessages.deletedAt)
        )
      )
    const answeredIds = new Set(answered.map((r) => r.id))

    const toRequeue = assigned
      .filter((c) => shouldRequeueOnAgentOffline(c.status, answeredIds.has(c.id)))
      .map((c) => c.id)
    if (toRequeue.length === 0) return

    const updated = await db
      .update(conversations)
      .set({ assignedAgentPrincipalId: null, updatedAt: new Date() })
      // Re-check assignee + open status in the WHERE so a concurrent reassign
      // or close between the read and here wins over the re-queue.
      .where(
        and(
          inArray(conversations.id, toRequeue),
          eq(conversations.assignedAgentPrincipalId, agentPrincipalId),
          eq(conversations.status, 'open')
        )
      )
      .returning()

    // Re-route each freed conversation to another active agent (routing fires
    // only when someone is active); any that can't be routed stay in
    // the unassigned queue, and we just broadcast that state. One at a time (not
    // in parallel) so the load-aware strategy sees each prior assignment and
    // spreads the batch across the online team instead of piling it onto one.
    for (const conversation of updated) {
      // The offline agent held these; the published update names them as the
      // previous assignee so their inbox stream removes the row.
      const prev = conversationScopeOf({
        ...conversation,
        assignedAgentPrincipalId: agentPrincipalId,
      })
      // assignRoutedConversation broadcasts the assigned DTO itself on success.
      if (await assignRoutedConversation(conversation, { prev })) continue
      // Not re-routed: broadcast the CURRENT row (re-read), so a reassignment
      // that landed during the await isn't clobbered by a stale "unassigned" DTO.
      const [current] = await db
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversation.id))
        .limit(1)
      if (current)
        await publishConversationUpdate(current.id, await conversationToDTO(current, 'agent'), prev)
    }
  } catch (err) {
    log.warn({ err }, 'requeue unanswered on agent offline failed')
  }
}

/** Agent action: set a conversation's triage priority. */
export async function setConversationPriority(
  conversationId: ConversationId,
  priority: ConversationPriority,
  actor: Actor,
  opts?: SystemCascadeOptions
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const existing = await loadConversationForWrite(conversationId, actor, opts)
  // A non-assignee triaging a snoozed thread wakes it back into the open queue.
  const wake = shouldWakeSnoozedOnTriage(
    existing.status,
    actor.principalId,
    existing.assignedAgentPrincipalId
  )
  const [updated] = await db
    .update(conversations)
    .set({
      priority,
      ...(wake ? { status: 'open' as const, snoozedUntil: null } : {}),
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversationId))
    .returning()
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  if (updated.priority !== existing.priority) {
    await emitPriorityChangeSystemMessage(conversationId, actor.principalId, updated.priority)
    void emitConversationPriorityChanged(actor, updated, existing.priority)
  }
  if (wake) void emitConversationStatusChanged(actor, updated, existing.status)
  return updated
}

/** Soft-delete a message. Team members may delete any message; a visitor may
 * delete only their own. Broadcasts a message_deleted event so open clients
 * drop the bubble. Idempotent. Branches on the message's (exactly one) parent
 * — a conversation-thread message keeps the full visitor-or-team-member
 * decision below; a ticket-thread message takes the narrower path at the
 * bottom (see its comment for why). */
export async function deleteConversationMessage(
  messageId: ConversationMessageId,
  actor: Actor
): Promise<void> {
  const [message] = await db
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.id, messageId))
    .limit(1)
  if (!message || (!message.conversationId && !message.ticketId)) {
    throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  }
  // A parent the actor cannot see answers exactly like a missing message, also
  // for the author of the message, before any other refusal. A customer the
  // paired ticket was shared with reaches the conversation as a participant,
  // and may delete only their own message there (canDeleteMessage).
  let parent: MessageParent
  let access = { participant: false }
  try {
    parent = await assertMessageParentVisible(message, actor)
  } catch (err) {
    const shared =
      err instanceof NotFoundError && message.conversationId
        ? await sharedTicketConversation(message.conversationId as ConversationId, actor)
        : null
    if (!shared) throw err
    parent = { kind: 'conversation', conversationId: shared.id, conversation: shared }
    access = { participant: true }
  }

  const authored = {
    senderType: message.senderType,
    authorPrincipalId: message.principalId,
    parent: permissionParentOf(parent),
    isInternal: message.isInternal,
  }

  if (parent.kind === 'ticket') {
    // Ticket-thread message: the same own-message / moderator rule as a
    // conversation.
    const decision = canDeleteMessage(actor, authored, null)
    if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)

    const deleted = await db
      .update(conversationMessages)
      .set({
        deletedAt: new Date(),
        deletedByPrincipalId: actor.principalId,
        updatedAt: new Date(),
      })
      .where(and(eq(conversationMessages.id, messageId), isNull(conversationMessages.deletedAt)))
      .returning({ id: conversationMessages.id })
    if (deleted.length > 0) await announceTicketThreadDelete(parent.ticketId, message, actor)

    // This branch emits no message.deleted, so the ticket's first response is
    // recomputed here: deleting the first reply moves it to the next one.
    // Best-effort, because the delete already landed. Dynamically imported:
    // this module imports nothing from the tickets domain.
    // A delete that changed no row, or removed a note or a message written
    // after the first response, cannot move it and is skipped.
    try {
      if (deleted.length > 0) {
        const { syncTicketFirstResponseAfterRemoval } =
          await import('@/lib/server/domains/tickets/ticket-first-response')
        await syncTicketFirstResponseAfterRemoval(parent.ticketId, message)
      }
    } catch (err) {
      log.warn(
        { err, ticket_id: parent.ticketId, message_id: messageId },
        'ticket first response recompute after a delete failed'
      )
    }
    return
  }

  const { conversationId, conversation } = parent
  const decision = canDeleteMessage(actor, authored, conversation, access)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)

  const githubCommentId =
    conversation.channel === 'github' && !message.isInternal
      ? message.metadata?.githubCommentId
      : undefined
  const lockForDelete = async (tx: Transaction) => {
    if (githubCommentId) return lockGitHubMessageForChange(tx, message, parent, actor, 'delete')
    const locked = await lockConversationForPreview(tx, conversationId)
    const lockedAccess =
      locked && access.participant
        ? {
            participant: await isSharedTicketParticipant(
              { id: conversationId, visitorPrincipalId: locked.visitorPrincipalId },
              actor,
              tx
            ),
          }
        : access
    if (!locked || !canDeleteMessage(actor, authored, locked, lockedAccess).allowed) {
      throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
    }
    return locked
  }
  if (githubCommentId) {
    const { deleteGitHubIssueComment } =
      await import('@/lib/server/domains/channels/github-deliver')
    await db.transaction(lockForDelete)
    await deleteGitHubIssueComment(conversationId, githubCommentId)
  }

  // The delete and the preview it may move land together. Only a
  // customer-visible message can be the one the preview shows (notes and
  // system lines never write it), so only its delete recomputes it.
  const movedPreview = await db.transaction(async (tx) => {
    const locked = await lockForDelete(tx)
    const deleted = await tx
      .update(conversationMessages)
      .set({
        deletedAt: new Date(),
        deletedByPrincipalId: actor.principalId,
        updatedAt: new Date(),
      })
      .where(and(eq(conversationMessages.id, messageId), isNull(conversationMessages.deletedAt)))
      .returning({ id: conversationMessages.id })
    if (deleted.length === 0 || message.isInternal || message.senderType === 'system') return null
    const latest = await newestCustomerVisibleMessage(tx, conversationId)
    const nextPreview = latest ? previewOfStoredMessage(latest) : null
    if (nextPreview === locked.lastMessagePreview) return null
    const [updated] = await tx
      .update(conversations)
      .set({ lastMessagePreview: nextPreview, updatedAt: new Date() })
      .where(eq(conversations.id, conversationId))
      .returning()
    return updated ?? null
  })
  // Open inboxes get the new preview before the deletion event that makes
  // them refetch their lists.
  if (movedPreview) {
    await publishConversationUpdate(conversationId, await conversationToDTO(movedPreview, 'agent'))
  }

  const deletedEvent = {
    kind: 'message_deleted' as const,
    conversationId,
    messageId,
  }
  // An internal note never reached the visitor, so its deletion must not either
  // (the message id would otherwise surface on the visitor's channel).
  if (message.isInternal) {
    publishAgentConversationEvent(deletedEvent)
  } else {
    publishConversationEvent(conversationId, deletedEvent)
  }

  // Internal-note deletion stays internal (no public webhook); mirror the
  // publishConversationEvent vs publishAgentConversationEvent split above.
  if (!message.isInternal) {
    void emitMessageDeleted(actor, message, conversation)
  }

  // A linked pair's thread also renders in its customer ticket.
  const { resolvePairTicketIdForConversation } =
    await import('@/lib/server/domains/tickets/pair-thread.service')
  const pairTicketId = await resolvePairTicketIdForConversation(conversationId)
  if (pairTicketId) await announceTicketThreadDelete(pairTicketId, message, actor)
}

/**
 * A message shown in a ticket thread was deleted: drop it from open ticket
 * threads, and tell the ticket's integrations when it was a public reply
 * (ticket.reply_deleted). An internal note's deletion stays inside the inbox.
 */
async function announceTicketThreadDelete(
  ticketId: TicketId,
  message: ConversationMessage,
  actor: Actor
): Promise<void> {
  publishTicketEvent(ticketId, { kind: 'ticket_message_deleted', ticketId, messageId: message.id })
  if (message.isInternal || message.senderType === 'system') return
  const { emitTicketReplyDeleted } = await import('@/lib/server/domains/tickets/ticket.webhooks')
  void emitTicketReplyDeleted(
    actor,
    ticketId,
    message.id,
    message.senderType === 'visitor' ? 'visitor' : 'agent'
  )
}

/**
 * The rating a call leaves on file: the first stands unless `replace`, and a
 * call without a rating keeps what is there (null when nothing is).
 */
function nextCsatRating(
  previous: number | null,
  given: number | undefined,
  { replace }: { replace: boolean }
): number | null {
  if (given === undefined) return previous
  if (previous === null || replace) return given
  return previous
}

/** The word for a 1 to 5 rating, as the team reads it. */
function csatWord(rating: number): string {
  return CSAT_WORDS[rating - 1] ?? `${rating}`
}

/** The code recordCsat refuses a rating with while the conversation is open. */
export const CSAT_CONVERSATION_OPEN = 'CSAT_CONVERSATION_OPEN'

/**
 * Record a visitor CSAT rating (1-5) on their conversation. A rating rates a
 * finished conversation, so it is accepted only once the conversation is
 * closed: while it is open (or snoozed) the call refuses with a ConflictError
 * coded CSAT_CONVERSATION_OPEN and writes nothing. The status is read under
 * the same row lock as the rating, so a reopen that lands first wins.
 *
 * The first score stands by default: the widget sends the rating and its
 * comment as two unordered calls, and a workflow may record a reply. The
 * emailed rating link passes `allowChange`, so a customer who tapped the wrong
 * face can correct it. A change keeps the first submission time and the
 * once-per-survey public event, and leaves an internal note for the team.
 *
 * A call that carries a comment never changes the rating, even with
 * `allowChange`: a comment is sent from a page that may hold a rating changed
 * since in another tab. `rating` may be left out of a comment, which needs a
 * rating already on file.
 */
export async function recordCsat(
  conversationId: ConversationId,
  rating: number | undefined,
  comment: string | undefined,
  actor: Actor,
  opts: { allowChange?: boolean } = {}
): Promise<void> {
  if (rating !== undefined && (!Number.isInteger(rating) || rating < 1 || rating > 5)) {
    throw new ValidationError('VALIDATION_ERROR', 'Rating must be between 1 and 5')
  }
  if (rating === undefined && !comment?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'A rating or a comment is required')
  }
  const conversation = await assertConversationViewable(conversationId, actor)
  // Only the visitor who owns the conversation can rate it.
  if (actor.principalId !== conversation.visitorPrincipalId) {
    throw new ForbiddenError('FORBIDDEN', 'Only the visitor can rate this conversation')
  }
  // The widget submits twice (rating first, then an optional comment), and the
  // two POSTs aren't ordered. Only write csatComment when a comment is actually
  // supplied, so a rating-only call can never null a comment that the follow-up
  // already saved (or that arrives in either order).
  const trimmedComment = comment?.trim() ? comment.trim().slice(0, 2000) : undefined

  // Lock the row and read its pre-update CSAT state in the same transaction so
  // the once-per-survey decisions are atomic. The widget fires the rating POST
  // without awaiting it, so a racing comment POST must serialize behind this
  // SELECT ... FOR UPDATE instead of both seeing a null rating and each emitting
  // conversation.csat_submitted.
  const { updated, isFirstSubmission, commentJustAdded, previousRating, commentChanged } =
    await db.transaction(async (tx) => {
      const [prev] = await tx
        .select({
          status: conversations.status,
          csatRating: conversations.csatRating,
          csatComment: conversations.csatComment,
          csatSubmittedAt: conversations.csatSubmittedAt,
        })
        .from(conversations)
        .where(eq(conversations.id, conversationId))
        .for('update')
      if (prev && prev.status !== 'closed') {
        throw new ConflictError(
          CSAT_CONVERSATION_OPEN,
          'This conversation is still open. It can be rated once it is resolved.'
        )
      }
      const next = nextCsatRating(prev?.csatRating ?? null, rating, {
        replace: !!opts.allowChange && trimmedComment === undefined,
      })
      if (next === null) {
        throw new ValidationError('VALIDATION_ERROR', 'Rate the conversation before commenting')
      }
      const [row] = await tx
        .update(conversations)
        .set({
          // A survey's score and submission time are established by the first
          // successful call. Follow-up/retried calls may add the optional comment
          // but cannot make reporting diverge from the once-only submitted event.
          csatRating: next,
          ...(trimmedComment !== undefined ? { csatComment: trimmedComment } : {}),
          csatSubmittedAt: prev?.csatSubmittedAt ?? new Date(),
          updatedAt: new Date(),
        })
        .where(eq(conversations.id, conversationId))
        .returning()
      // Each public webhook fires on the single call that completes its meaning:
      // csat_submitted on the first submission (the rating is banked instantly),
      // csat_comment_added when a comment first lands. Deciding from the locked
      // prev state keeps each event to once per survey under concurrent POSTs.
      return {
        updated: row,
        isFirstSubmission: prev?.csatRating == null,
        commentJustAdded: trimmedComment !== undefined && prev?.csatComment == null,
        previousRating: prev?.csatRating ?? null,
        commentChanged: trimmedComment !== undefined && trimmedComment !== prev?.csatComment,
      }
    })

  // Surface the rating to the agent inbox live (agent-only fields stripped for
  // the visitor). This fires on every call so a follow-up comment still lands.
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  // Emit after the transaction commits so a rolled-back write never webhooks.
  // A change to a rating on file raises csat_changed below.
  if (isFirstSubmission) void emitConversationCsatSubmitted(actor, updated)
  if (commentJustAdded) void emitConversationCsatCommentAdded(actor, updated)

  // The rating is team-visible signal the visitor already knows they gave, so
  // the thread marker is internal-only and only posts once per survey.
  const stored = updated.csatRating ?? 0
  if (isFirstSubmission) {
    await emitSystemMessage(
      conversationId,
      `The customer rated this conversation ${csatWord(stored)} (${stored} out of 5)`,
      { kind: 'csat_submitted', rating: stored },
      { internal: true }
    )
  } else if (previousRating !== null && previousRating !== stored) {
    void emitConversationCsatChanged(actor, updated, previousRating)
    await emitSystemMessage(
      conversationId,
      `The customer changed their rating from ${csatWord(previousRating)} to ${csatWord(stored)} (${stored} out of 5)`,
      { kind: 'csat_submitted', rating: stored },
      { internal: true }
    )
    // A changed score follows the same outcome rule as a first one, so the AI
    // agent's resolution never stays confirmed by a rating since taken back.
    try {
      const { reconcileResolutionAfterCsatChange } =
        await import('@/lib/server/domains/assistant/assistant.involvement')
      await reconcileResolutionAfterCsatChange(
        conversationId,
        stored,
        updated.csatSubmittedAt ?? new Date()
      )
    } catch (err) {
      log.warn({ err }, 'reconcile assistant resolution after csat change failed')
    }
  }
  // The comment is the useful part of a low score, so the team reads it in
  // the thread rather than only in a webhook.
  if (commentChanged && updated.csatComment) {
    await emitSystemMessage(
      conversationId,
      `The customer commented: "${updated.csatComment}"`,
      undefined,
      { internal: true }
    )
  }

  // Mirror the CSAT rating onto Quackback AI's involvement when it was the last handler
  // (best-effort — never fails the rating; the assistant domain owns it). The
  // resolved_confirmed trigger rides the csat_submitted event instead: the
  // assistant reaction in events/event-reactions.ts confirms the involvement off the
  // first submission, keeping cross-domain outcome logic on the bus.
  void import('@/lib/server/domains/assistant/assistant.orchestrator')
    .then((m) => m.attributeCsatIfLastHandler(conversationId, stored))
    .catch((err) => log.warn({ err }, 'attribute csat to assistant involvement failed'))
}

/**
 * Which side of a conversation the actor speaks for. Ownership beats role: a
 * team member inside a thread THEY own (their own portal/widget conversation)
 * is the visitor there — deriving from role alone would echo their typing back
 * to them as "agent is typing" and stamp the wrong read watermark.
 */
function conversationSideFor(conversation: Conversation, actor: Actor): ConversationSide {
  return isTeamMember(actor.role) && conversation.visitorPrincipalId !== actor.principalId
    ? 'agent'
    : 'visitor'
}

/** Broadcast an ephemeral typing signal (never persisted). */
export async function signalTyping(conversationId: ConversationId, actor: Actor): Promise<void> {
  // Same access gate as reading the thread — prevents spoofing typing into a
  // conversation the actor can't see. A customer the ticket was shared with
  // types on it too.
  const conversation = await assertConversationViewable(conversationId, actor)
  const side = conversationSideFor(conversation, actor)
  // The typist id rides along so the stream layer can drop the typist's own echo.
  publishTyping(
    conversationId,
    side,
    new Date().toISOString(),
    actor.principalId,
    conversationScopeOf(conversation)
  )
}

/** Mark a conversation read up to now for the actor's side of it. */
export async function markConversationRead(
  conversationId: ConversationId,
  actor: Actor,
  opts?: SystemCascadeOptions
): Promise<void> {
  // A customer the ticket was shared with marks it read too, on their own
  // watermark below.
  const conversation = opts?.systemCascade
    ? await loadConversationForWrite(conversationId, actor, opts)
    : await assertConversationViewable(conversationId, actor)
  const now = new Date()
  const side = conversationSideFor(conversation, actor)
  // A customer the ticket was shared with reads on their own watermark: the
  // requester's unread state and read receipt stay the requester's.
  if (
    side === 'visitor' &&
    actor.principalId !== conversation.visitorPrincipalId &&
    (await isSharedTicketParticipant(conversation, actor))
  ) {
    await markParticipantRead(conversation.id, actor.principalId!, now)
    return
  }
  await db
    .update(conversations)
    .set(side === 'agent' ? { agentLastReadAt: now } : { visitorLastReadAt: now })
    .where(eq(conversations.id, conversation.id))
  // No envelope: `conversation` was read before this write. The publish reads
  // its owner at send time.
  publishConversationEvent(conversationId, {
    kind: 'read',
    conversationId,
    side,
    at: now.toISOString(),
  })
}

/** The watermark write + agent-side publish both unread entry points share. */
async function applyAgentUnreadWatermark(
  conversation: Conversation,
  anchorCreatedAt: Date
): Promise<void> {
  const watermark = unreadWatermarkFromAnchor(conversation.agentLastReadAt, anchorCreatedAt)
  await db
    .update(conversations)
    .set({ agentLastReadAt: watermark })
    .where(eq(conversations.id, conversation.id))
  // No envelope: `conversation` is the caller's earlier read. The publish
  // reads its owner at send time.
  publishAgentConversationEvent({
    kind: 'read',
    conversationId: conversation.id,
    side: 'agent',
    at: (watermark ?? new Date(0)).toISOString(),
  })
}

/**
 * Move a conversation's AGENT read watermark to just before an anchor
 * TIMESTAMP — the shared core of `markConversationUnreadFromMessage`, and the
 * CONVERGENCE PHASE 3 delegate for a LEGACY ticket-parented "mark unread from
 * here" anchor on a linked customer pair (ticket-unread.service.ts): the
 * pair's watermark truth is the conversation's, so rewinding from a
 * ticket-parented legacy row moves THIS watermark instead of writing the
 * retired `tickets.assignee_last_read_at` column. Agent-gated; the anchor's
 * existence/parent validation stays with the caller (each caller scopes it to
 * its own parent of the pair).
 */
export async function markConversationUnreadAt(
  conversationId: ConversationId,
  anchorCreatedAt: Date,
  actor: Actor,
  opts?: SystemCascadeOptions
): Promise<void> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const conversation = await loadConversationForWrite(conversationId, actor, opts)
  await applyAgentUnreadWatermark(conversation, anchorCreatedAt)
}

/**
 * Mark a conversation unread for the AGENT side starting at a specific message —
 * the "mark unread from here" action. Moves the agent read-watermark to just
 * before the anchor (backwards-only, see unreadWatermarkFromAnchor) so the
 * anchor and everything after it resurface as unread in the inbox. Agent-gated
 * and published on the inbox channel ONLY: the visitor must never see the
 * agent's watermark move backward (it would wrongly revert a "seen" indicator on
 * the visitor's own messages).
 */
export async function markConversationUnreadFromMessage(
  conversationId: ConversationId,
  messageId: ConversationMessageId,
  actor: Actor,
  opts?: SystemCascadeOptions
): Promise<void> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const conversation = await loadConversationForWrite(conversationId, actor, opts)
  // The anchor must belong to this conversation and not be soft-deleted.
  const [message] = await db
    .select({
      createdAt: conversationMessages.createdAt,
      deletedAt: conversationMessages.deletedAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, messageId),
        eq(conversationMessages.conversationId, conversationId)
      )
    )
    .limit(1)
  if (!message || message.deletedAt) {
    throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  }
  await applyAgentUnreadWatermark(conversation, message.createdAt)
}

// -------------------------------------------------------------- assistant (Quackback AI) ---

/** Actor for an assistant-authored write: the system actor, carrying Quackback AI's principal id. */
function assistantActor(principalId: PrincipalId): Actor {
  return { ...systemActor(), principalId }
}

/**
 * Cheap synchronous gate before spending on an assistant turn: only the widget
 * channel triggers Quackback AI today (email + other sources join later phases), and a
 * thread a human deliberately closed must not summon Quackback AI on the reopen.
 *
 * CONVERGENCE PHASE 1b: a conversation PAIRED with a customer ticket (a
 * "backing conversation") is additionally gated out at the dispatch site via
 * `isPairedWithCustomerTicket` — an async probe, so it can't live in this sync
 * gate. Intake-created backing conversations also carry source 'ticket_form',
 * which fails the check above on its own; the pair probe is what covers LEGACY
 * widget-source pairs (a messenger conversation linked after the fact).
 */
export function shouldConsiderAssistant(
  conversation: Conversation,
  priorStatus: ConversationStatus | null
): boolean {
  if (conversation.source !== 'widget') return false
  if (priorStatus === 'closed') return false
  return true
}

/**
 * CONVERGENCE PHASE 1b (convergence-design.md, side-effect model): whether
 * this conversation is PAIRED with a CUSTOMER ticket — one `ticket_conversations`
 * row, ticket_type 'customer' (at most one can exist, per the partial unique
 * index). Pair conversations are gated OUT of the assistant turn: the thread
 * is the ticket's, governed by the ticket workflow, and Quackback AI fronting it
 * would double up. This is the PRIMARY Quackback AI gate (the intake-time source
 * label only covers 1b-created rows) and it applies to every visitor message
 * on the pair, which closes the Phase 1a flag — a portal/widget requester
 * reply redirected onto the pair conversation no longer summons Quackback AI.
 *
 * The probe lives here rather than in the tickets domain's pair-thread.service
 * because conversation.service.ts imports nothing from the tickets domain
 * (the Phase 1a redirect deliberately keeps that edge one-directional);
 * `ticketConversations` is schema, not the domain. events/targets.ts carries
 * the identical probe for the team-bell suppression.
 */
export async function isPairedWithCustomerTicket(conversationId: ConversationId): Promise<boolean> {
  const [link] = await db
    .select({ ticketId: ticketConversations.ticketId })
    .from(ticketConversations)
    .where(
      and(
        eq(ticketConversations.conversationId, conversationId),
        eq(ticketConversations.ticketType, 'customer')
      )
    )
    .limit(1)
  return !!link
}

interface AppendAssistantReplyOpts {
  waiting: boolean
  /** A queued workflow advances past the reply in this same transaction. */
  onInserted?: (tx: Transaction, messageId: ConversationMessageId) => Promise<void>
  onlyIf?: (tx: Transaction) => Promise<boolean>
  citations?: ConversationMessageCitation[]
  contentJson?: TiptapContent | null
  metadata?: ConversationMessageMetadata | null
  /** The assistant closed this conversation earlier in the same turn
   *  (end_conversation): its closing words leave it closed. */
  closedThisTurn?: boolean
  /** Immediate text on a rating branch leaves status to an explicit Reopen. */
  ratingReply?: boolean
  /** The AI agent's own answer in a turn, not a workflow's message: one to a
   *  test customer finishes the launch plan's AI step. */
  answer?: boolean
}

/**
 * Append a reply authored by the assistant service principal — the message-
 * append primitive for Quackback AI. Like an agent reply it bumps the last-message
 * preview and reopens a closed thread (except a rating ask, or the AI agent's
 * last words after it closed the thread itself, which leave it closed), but it never claims assignment (Quackback AI
 * fronts, it does not own) and it never marks the agent side read. `waiting`
 * controls the customer wait clock: an answer stops it; a hand-off restarts it
 * so the team sees a thread waiting on a human. Delivered over the normal
 * realtime publish; the visitor agent-reply NOTIFICATION is suppressed (an
 * assistant reply is instant and in-session, not an offline follow-up), but the
 * message still webhooks as an ordinary conversation message.
 *
 * `contentJson`/`metadata` (Phase C conversational block layer): a block send
 * carries its resolved rich body as contentJson and its structured payload as
 * metadata.block. Both default to null/undefined so Quackback AI's own two call
 * sites (a plain-text answer, the handover line) are unaffected. Returns the
 * posted message's DTO so a block send can read back its id (stamped onto an
 * InputWaitCursor when the plan parks right after).
 *
 * `onlyIf` makes the post conditional: the conversation row is locked first,
 * and the reply posts only when `onlyIf` returns true on that same
 * transaction, so two concurrent conditional posts decide one after the
 * other. A declined post writes and publishes nothing and returns null.
 */
export async function appendAssistantReply(
  conversationId: ConversationId,
  content: string,
  author: ConversationAuthorInput,
  opts: AppendAssistantReplyOpts & { onlyIf: NonNullable<AppendAssistantReplyOpts['onlyIf']> }
): Promise<ConversationMessageDTO | null>
export async function appendAssistantReply(
  conversationId: ConversationId,
  content: string,
  author: ConversationAuthorInput,
  opts: AppendAssistantReplyOpts & { onlyIf?: undefined }
): Promise<ConversationMessageDTO>
export async function appendAssistantReply(
  conversationId: ConversationId,
  content: string,
  author: ConversationAuthorInput,
  opts: AppendAssistantReplyOpts
): Promise<ConversationMessageDTO | null> {
  const isWorkflowBlock = Boolean(opts.metadata?.block)
  const txResult = await db.transaction(async (tx) => {
    const select = tx.select().from(conversations).where(eq(conversations.id, conversationId))
    const [existing] = opts.onlyIf ? await select.for('update') : await select.limit(1)
    if (!existing) throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
    if (opts.onlyIf && !(await opts.onlyIf(tx))) return null
    const [message] = await tx
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId: author.principalId,
        senderType: 'agent',
        content,
        contentJson: opts.contentJson ?? null,
        citations: opts.citations?.length ? opts.citations : null,
        metadata: opts.metadata ?? null,
      })
      .returning()
    // A rating ask (a csat block) follows the close it rates, and the AI
    // agent's last words follow the close it made itself: both leave a closed
    // conversation closed, keeping when it was resolved.
    const keepsStatus = opts.metadata?.block?.kind === 'csat' || opts.closedThisTurn === true
    const nextStatus = keepsStatus
      ? existing.status
      : applyAgentReopenStatus(
          existing.status,
          getChannelDescriptor(existing.channel)?.reopenOnReply ?? 'always'
        )
    const [updated] = await tx
      .update(conversations)
      .set({
        lastMessageAt: message.createdAt,
        lastMessagePreview: preview(content, []),
        waitingSince: opts.waiting ? message.createdAt : null,
        // Never write an earlier snapshot back over a concurrent change.
        ...(opts.ratingReply
          ? {}
          : {
              status: nextStatus,
              resolvedAt: keepsStatus
                ? existing.resolvedAt
                : resolvedAtForStatus(nextStatus, message.createdAt),
            }),
        updatedAt: message.createdAt,
      })
      .where(eq(conversations.id, conversationId))
      .returning()
    // A recovered workflow skips committed blocks. Its message event must
    // survive the same commit as the reply and any progress or input wait.
    if (isWorkflowBlock) {
      await writeEventsToOutbox(tx, (collect) =>
        emitMessageCreated(
          assistantActor(author.principalId),
          author,
          message,
          updated,
          false,
          collect
        )
      )
    }
    await opts.onInserted?.(tx, message.id)
    return { conversation: updated, message }
  })
  if (!txResult) return null
  if (opts.answer) {
    void import('@/lib/server/domains/onboarding/try-it').then((m) =>
      m.markTriedForTestConversation(
        txResult.conversation.visitorPrincipalId as PrincipalId | null,
        'agentAnswered'
      )
    )
  }

  const authored = await resolveAuthorAudiences(author)
  const messageDTO = toMessageDTO(txResult.message, authored.supportAuthor, author.principalId)
  let conversationUpdated = false
  try {
    const conversationDTO = await conversationToDTO(txResult.conversation, 'agent')
    await publishConversationUpdate(conversationDTO.id, conversationDTO)
    conversationUpdated = true
  } catch (err) {
    if (!isWorkflowBlock) throw err
    // The reply is already committed and recovery will skip it. Deliver
    // the message on its own so Messenger sees it and the inbox refetches.
    log.warn({ err, conversationId }, 'conversation update failed for a saved workflow reply')
  }
  publishConversationMessage(
    txResult.conversation.id,
    {
      visitor: toMessageDTO(txResult.message, authored.customerAuthor, author.principalId),
      agent: messageDTO,
    },
    { conversationUpdated },
    conversationScopeOf(txResult.conversation)
  )
  // A translated workflow message carries the original it was translated
  // from. Like a teammate's translated reply, an open inbox thread gets it on
  // an inbox-only message_updated event, so "Show original" appears live and
  // the visitor's channel never sees it.
  const translatedFrom = txResult.message.metadata?.translatedFrom
  if (translatedFrom) {
    publishAgentConversationEvent(
      {
        kind: 'message_updated',
        conversationId: txResult.conversation.id,
        message: { ...asAgentMessage(messageDTO), translatedFrom },
      },
      conversationScopeOf(txResult.conversation)
    )
  }
  if (!isWorkflowBlock) {
    void emitMessageCreated(
      assistantActor(author.principalId),
      author,
      txResult.message,
      txResult.conversation,
      false
    )
  }
  return messageDTO
}

/**
 * Post an agent-only internal note (authored by Quackback AI) recording why it handed
 * off, so the teammate who picks the conversation up has context at a glance.
 * Inbox channel only — it never reaches the visitor, mirroring `addNote`.
 */
export async function appendAssistantHandoffNote(
  conversationId: ConversationId,
  packet: {
    reason: string
    customerNeed: string
    attempted: string[]
    recommendedNextStep: string
  },
  author: ConversationAuthorInput
): Promise<void> {
  const sentence = (value: string) => value.trim().replace(/[.!?]+$/u, '')
  const why = HANDOFF_REASON_LABELS[packet.reason] ?? packet.reason.replace(/_/g, ' ')
  const attempted = packet.attempted.map(sentence).filter(Boolean)
  const content = [
    `The customer needs ${sentence(packet.customerNeed)}.`,
    attempted.length > 0 ? `The AI agent tried: ${attempted.join('; ')}.` : null,
    `Next step: ${sentence(packet.recommendedNextStep)}.`,
    `Handoff reason: ${why}.`,
  ]
    .filter((part): part is string => part !== null)
    .join(' ')
  const [message] = await db
    .insert(conversationMessages)
    .values({
      conversationId,
      principalId: author.principalId,
      senderType: 'agent',
      isInternal: true,
      content,
    })
    .returning()
  const messageDTO = toMessageDTO(message, authorFromInput(author), author.principalId)
  publishAgentConversationEvent({ kind: 'message', conversationId, message: messageDTO })
}

/**
 * Post an agent-only internal note (authored by Quackback AI) announcing a write-tool
 * proposal awaiting a teammate's approval. Inbox channel only, mirroring
 * `appendAssistantHandoffNote`; the note is a point-in-time snapshot, the
 * pending action row (not this message) drives the actual approve/reject.
 */
export async function appendAssistantPendingActionNote(
  conversationId: ConversationId,
  pendingAction: AssistantPendingActionSurface,
  author: ConversationAuthorInput
): Promise<void> {
  const [message] = await db
    .insert(conversationMessages)
    .values({
      conversationId,
      principalId: author.principalId,
      senderType: 'agent',
      isInternal: true,
      content: `Waiting for a teammate to confirm: ${pendingAction.summary}`,
      metadata: { assistantPendingAction: pendingAction },
    })
    .returning()
  const messageDTO = toMessageDTO(message, authorFromInput(author), author.principalId)
  publishAgentConversationEvent({ kind: 'message', conversationId, message: messageDTO })
}

/** "This request timed out…" customer-visible notice when a pending action expires unattended. */
export async function emitAssistantActionExpiredSystemMessage(
  conversationId: ConversationId
): Promise<void> {
  await emitSystemMessage(
    conversationId,
    'This request timed out before a teammate could review it.',
    { kind: 'assistant_action_expired' }
  )
}

/**
 * Execute a hand-off Quackback AI decided on: record the structured reason on the
 * conversation for the receiving human, keep it open, and route it to a
 * teammate via the existing auto-assign strategy (Quackback AI never opens a stream, so
 * it is never a routing candidate). If nobody is routable it stays in the
 * unassigned queue with the wait clock running.
 */
export async function executeAssistantHandoff(
  conversationId: ConversationId,
  reason: string,
  author: ConversationAuthorInput
): Promise<void> {
  await loadConversationOr404(conversationId)
  const [updated] = await db
    .update(conversations)
    .set({
      status: 'open',
      // A conversation the assistant holds is released so routing can place
      // it with a teammate; a teammate's assignment stays as it is.
      assignedAgentPrincipalId: sql`CASE WHEN ${eq(conversations.assignedAgentPrincipalId, author.principalId)} THEN NULL ELSE ${conversations.assignedAgentPrincipalId} END`,
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversationId))
    .returning()
  try {
    const { ensureAssistantEscalationReasonAttribute } =
      await import('@/lib/server/domains/conversation-attributes/conversation-attribute.service')
    const { setConversationAttribute } =
      await import('@/lib/server/domains/conversation-attributes/set-attribute.service')
    await ensureAssistantEscalationReasonAttribute()
    await setConversationAttribute({ conversationId }, 'assistant_escalation_reason', reason, 'ai')
  } catch (err) {
    log.warn({ err, conversationId }, 'failed to write escalation reason attribute')
  }
  // A visitor-visible transition marker so the customer clearly sees the shift
  // from Quackback AI to the human team (localized on the client via systemEvent.kind).
  await emitSystemMessage(conversationId, 'Connecting you to the team', {
    kind: 'assistant_handoff',
  })
  // Give handoff rules first choice. Their worker runs normal routing
  // afterwards if the conversation still needs a destination.
  const { hasLiveWorkflowForTrigger } =
    await import('@/lib/server/domains/workflows/workflow.service')
  const deferRouting = await hasLiveWorkflowForTrigger('assistant.handed_off')
  const assigned = deferRouting ? null : await assignRoutedConversation(updated)
  // assignRoutedConversation broadcasts the assigned DTO itself on success; when
  // routing declines (or a workflow owns the handoff), still surface the update.
  if (!assigned) {
    await publishConversationUpdate(updated.id, await conversationToDTO(updated, 'agent'))
  }
  // AI attribute classification (AI-ATTRIBUTES-PARITY-SPEC.md Phase 1) runs
  // BEFORE the event dispatches below, so a workflow condition on
  // assistant.handed_off sees freshly classified attribute values rather than
  // a stale (or never-set) one. Flag-gated and non-blocking inside the
  // service itself; a failure here must never block the hand-off, hence the
  // defensive catch even though the service already never throws.
  try {
    await classifyConversationAttributes(conversationId, { trigger: 'handoff' })
  } catch (err) {
    log.warn({ err, conversationId }, 'pre-handoff attribute classification failed')
  }
  // Let workflows/webhooks react to the hand-off — Quackback AI (the assistant service
  // principal) performed it, so the actor mirrors other service-authored events.
  // The caller already holds Quackback AI's identity; no principal lookup needed here.
  try {
    await dispatchAssistantHandedOff(
      buildEventActor({
        principalId: author.principalId,
        displayName: author.displayName ?? undefined,
      }),
      conversationId,
      reason,
      deferRouting
    )
  } catch (err) {
    // If we couldn't persist the handoff, there may never be a worker to route it.
    log.warn({ err, conversationId }, 'Could not queue handoff. Checking for a destination')
    if (deferRouting) await routeAfterWorkflows(conversationId, 'handoff')
  }
}
