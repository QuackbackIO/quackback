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
import { afterCommit } from '@/lib/server/workspaces/after-commit'
import { insertAssistantNote } from './assistant-note'
import { settleConversationSnooze } from './conversation.sla'
import { afterReply } from '@/lib/server/messages/after-reply'
import { fallbackAuthor, loadReplyProfiles } from '../principals/principal-display'
import type { ConversationStatusOrigin } from '@/lib/server/events/types'
import { writeEventsToOutbox } from '@/lib/server/events/outbox-dispatch'
import {
  db,
  eq,
  gt,
  and,
  isNull,
  isNotNull,
  lte,
  inArray,
  sql,
  conversations,
  conversationMessages,
  events,
  ticketConversations,
  teams,
  principal,
  user,
  type Conversation,
  type Ticket,
  type ConversationSystemEvent,
  withWorkflowAttribution,
  type AssistantPendingActionSurface,
  type ConversationMessageMetadata,
} from '@/lib/server/db'
import { messageCreatedAt } from '@/lib/server/messages/message-time'
import {
  isSurveyTap,
  resolveBlockReply,
  type VisitorReplyContent,
  type BlockReplyInput,
  type ResolvedBlockReply,
} from './block-reply'
import { lockWorkflowAssignee, prepareConversationAssignee } from '../principals/inbox-assignment'
import { isTeamMember } from '@/lib/shared/roles'
import type {
  ConversationAttachment,
  ConversationMessage,
  ConversationMessageCitation,
  Team,
  Transaction,
} from '@/lib/server/db'
import { recordTeamChange, teamSkipReason, type TeamWatch } from './routing/team-watch'
import { findTeam, getTeam, setRoundRobinCursor } from '@/lib/server/domains/teams'
import { isBlocked } from '@/lib/server/domains/principals/blocking'
import { isTypeId } from '@quackback/ids'
import type {
  ConversationId,
  ConversationMessageId,
  EvtId,
  AssistantInvolvementId,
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
import { newestCustomerVisibleMessage, previewOfStoredMessage } from './conversation.preview'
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
  recordTeammateOpening,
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
import type { SQL } from 'drizzle-orm'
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
  actor: Actor,
  tx?: Transaction
): Promise<Conversation> {
  try {
    return await assertConversationVisible(conversationId, actor, tx)
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err
    const shared = await sharedTicketConversation(conversationId, actor, tx)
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
  actor: Actor,
  tx?: Transaction
): Promise<Conversation | null> {
  if (!actor.principalId || actor.principalType === 'service') return null
  const select = (tx ?? db).select().from(conversations).where(eq(conversations.id, conversationId))
  // In a transaction the row stays locked, like assertConversationVisible's.
  const [row] = tx ? await select.for('no key update') : await select.limit(1)
  if (!row || !(await isSharedTicketParticipant(row, actor, tx))) return null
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
 * Resolve the same structured reply for the closed-conversation check
 * and the send. A rating tap can be a retry. Check for its receipt only
 * once the send holds the conversation lock and has verified the visitor.
 */
export async function resolveVisitorBlockReply(
  conversationId: ConversationId,
  input: BlockReplyInput,
  message: VisitorReplyContent
): Promise<(ResolvedBlockReply & { ratingTap?: true }) | null> {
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

  if (blockMessage?.conversationId !== conversationId) return null
  const ratingTap = isSurveyTap(input, message)
  const [alreadyAnswered] = ratingTap
    ? []
    : await db
        .select({ id: conversationMessages.id })
        .from(conversationMessages)
        .where(
          and(
            eq(conversationMessages.conversationId, conversationId),
            sql`${conversationMessages.metadata}->'blockReply'->>'inReplyToMessageId' = ${input.inReplyToMessageId}`
          )
        )
        .limit(1)
  const answer = resolveBlockReply(blockMessage, !!alreadyAnswered, input)
  return ratingTap && answer ? { ...answer, ratingTap: true } : answer
}

/** The first tap wins even if two devices saw an unanswered survey.
 * A link can correct the score later without rewriting that message. */
async function savedSurveyReply(tx: Transaction, conversationId: ConversationId, promptId: string) {
  const [answer] = await tx
    .select()
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.conversationId, conversationId),
        eq(conversationMessages.senderType, 'visitor'),
        sql`${conversationMessages.metadata} #>> '{blockReply,kind}' = 'csat'`,
        sql`${conversationMessages.metadata} #>> '{blockReply,inReplyToMessageId}' = ${promptId}`
      )
    )
    .orderBy(conversationMessages.createdAt, conversationMessages.id)
    .limit(1)
  if (answer?.deletedAt || answer?.isInternal) {
    throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  }
  return answer
}

/**
 * The account email a visitor has proven they own, or null. Confirmed means
 * the account's address is verified: a sign-in through the mailbox or an
 * identity provider, or a widget identity token the host app signed. An
 * anonymous visitor has none, and neither does a password sign-up nobody
 * confirmed. Read from the account, never from what the caller passed, so no
 * channel can vouch for an address on the visitor's behalf.
 */
export async function confirmedAccountEmail(principalId: PrincipalId): Promise<string | null> {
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
  // stale reply becomes ordinary text, except for a retried survey tap. A
  // blockReply targeting no conversation at all (a brand-new thread) can
  // never be valid — nothing to have parked a block on yet.
  const resolvedBlockReply =
    input.blockReply && input.conversationId
      ? await resolveVisitorBlockReply(input.conversationId, input.blockReply, {
          content: input.content,
          attachments: input.attachments,
          contentJson,
        })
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
  const matchedReply = resolvedBlockReply?.metadata.blockReply
  if (matchedReply?.kind === 'csat') validateRating(matchedReply.rating, matchedReply.comment)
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
      // Lock before the message FK pins its author. Removal may already
      // own this chat and need an exclusive lock to delete the author.
      const [existing] = await tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, input.conversationId))
        .for(matchedReply?.kind === 'csat' ? 'update' : 'no key update')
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
      // A survey reply consumes the question. Check the customer's right
      // to rate and read the latest close and score under the same lock that
      // protects this message. A refusal must leave the question available.
      conversation =
        matchedReply?.kind === 'csat' ? await ratingConversation(existing.id, actor, tx) : existing
      if (matchedReply?.kind === 'csat' && resolvedBlockReply?.ratingTap) {
        const saved = await savedSurveyReply(tx, conversation.id, matchedReply.inReplyToMessageId)
        if (saved) {
          // Older sends committed the tap before its score. Only repair the
          // original close, and never take a new score from a retry.
          const reply = saved.metadata?.blockReply
          if (
            conversation.status === 'closed' &&
            conversation.csatRating === null &&
            conversation.resolvedAt &&
            saved.createdAt >= conversation.resolvedAt &&
            reply?.kind === 'csat'
          ) {
            const change = ratingChange(conversation, reply.rating, reply.comment)
            change.values.csatSubmittedAt = saved.createdAt
            const [updated] = await tx
              .update(conversations)
              .set(change.values)
              .where(eq(conversations.id, conversation.id))
              .returning()
            const [origin] = await tx
              .select({ id: events.eventId })
              .from(events)
              .where(
                and(
                  eq(events.type, 'message.created'),
                  sql`${events.payload}->'message'->>'id' = ${saved.id}`,
                  eq(events.entityId, conversation.id)
                )
              )
              .limit(1)
            const savedRating = await storeRatingEvents(
              tx,
              actor,
              updated,
              change,
              origin?.id as EvtId | undefined
            )
            return { conversation: updated, message: saved, repeated: true as const, savedRating }
          }
          return { conversation, message: saved, repeated: true as const }
        }
      }
      priorStatus = conversation.status
      heldInSpam = isHeldInSpam(conversation)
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
        createdAt: messageCreatedAt,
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
    const rating =
      matchedReply?.kind === 'csat'
        ? ratingChange(conversation, matchedReply.rating, matchedReply.comment)
        : undefined
    const [updated] = await tx
      .update(conversations)
      .set({
        ...rating?.values,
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
        updatedAt: rating ? new Date() : message.createdAt,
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

    await settleConversationSnooze(tx, updated, conversation.status, new Date())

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
    // Keep the reply, score, timeline and both events behind one commit.
    // The message event identifies this tap to a waiting follow-up.
    const savedRating = rating
      ? await storeRatingEvents(tx, actor, updated, rating, outbox?.messageEventId)
      : undefined
    return {
      conversation: updated,
      message,
      releaseEvents: outbox?.release,
      savedRating,
      answerDirectly: considerAssistant && !outbox?.deferred,
    }
  })

  const authored = await resolveAuthorAudiences(author)
  const visitorMessage = toMessageDTO(txResult.message, authored.customerAuthor)
  const publishSavedRating = async () => {
    if (!txResult.savedRating) return
    // The send has committed. A realtime failure cannot undo it, and the
    // saved events can still advance the workflow and AI report.
    await publishRating(txResult.conversation, txResult.savedRating).catch((err) => {
      log.warn(
        { err, conversationId: txResult.conversation.id },
        'publish saved chat rating failed'
      )
    })
  }

  // A repaired rating has its own notices. Never replay the visitor message.
  if (txResult.repeated) {
    await publishSavedRating()
    return {
      conversation: await conversationToDTO(txResult.conversation, 'visitor'),
      message: visitorMessage,
      created: false,
    }
  }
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

  await publishSavedRating()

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

  const authored = await resolveAuthorAudiences(agent)
  // Events carry the name the customer saw (a personal key shows its creator).
  const eventAuthor = withShownName(agent, authored.publicAuthor)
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

    // Save both events with the conversation, so a crash cannot skip its rules.
    const releaseEvents = await recordTeammateOpening(tx, actor, eventAuthor, message, updated)
    return { conversation: updated, message, releaseEvents }
  })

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

  await txResult.releaseEvents()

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
      .for('no key update')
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
        createdAt: messageCreatedAt,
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

    await settleConversationSnooze(tx, updated, existing.status, new Date())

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
  onInserted?: (tx: Transaction, current: Conversation) => Promise<void>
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

  // A queued workflow must commit the note, event and next step together.
  // Resolve the displayed author before opening that transaction.
  const queued = onInserted && { onInserted, author: await resolveAuthor(agent) }
  const message = await db.transaction(async (tx) => {
    await loadConversationForWrite(conversationId, actor, undefined, tx)
    const [inserted] = await tx
      .insert(conversationMessages)
      .values({
        createdAt: messageCreatedAt,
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
      await queued.onInserted(tx, current)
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

type ConversationWriteOptions = SystemCascadeOptions & {
  /** Check the locked row before applying a delayed workflow action. */
  beforeWrite?: (current: Conversation) => void
}

// Keep the status, SLA and outbox under one lock. Publish after commit.
async function guardedWrite(
  id: ConversationId,
  actor: Actor,
  opts: ConversationWriteOptions | undefined,
  change: (existing: Conversation, now: Date) => Partial<Conversation>
) {
  return db.transaction(async (tx) => {
    const existing = await loadConversationForWrite(id, actor, opts, tx)
    opts?.beforeWrite?.(existing)
    const now = new Date()
    const [updated] = await tx
      .update(conversations)
      .set({ ...change(existing, now), updatedAt: now })
      .where(eq(conversations.id, id))
      .returning()
    await settleConversationSnooze(tx, updated, existing.status)
    // A timed wake can leave a spam conversation open before Restore.
    const restored = existing.endReason === 'spam' && updated.endReason === null
    if (updated.status !== existing.status || restored) {
      await emitConversationStatusChanged(actor, updated, existing.status, undefined, tx)
    }
    return { existing, updated }
  })
}

/** Agent action: set a conversation's status (open / snoozed / closed). */
export async function setConversationStatus(
  conversationId: ConversationId,
  status: ConversationStatus,
  actor: Actor,
  attribution?: SystemNoticeAttribution & ConversationStatusOrigin,
  lifecycle?: 'closed' | 'auto_closed',
  opts?: ConversationWriteOptions & {
    beforeClose?: (tx: Transaction) => Promise<void>
    tx?: Transaction
  }
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const save = async (tx: Transaction) => {
    const existing = await loadConversationForWrite(conversationId, actor, opts, tx)
    opts?.beforeWrite?.(existing)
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
        // A repeated Close is the same resolution. Leave the stored time
        // untouched, including its precision and any legacy null.
        resolvedAt:
          status === 'closed' && previous === 'closed'
            ? undefined
            : resolvedAtForStatus(status, now),
        updatedAt: now,
        // Reopening (or snoozing) a thread in Spam takes it out of Spam, the
        // same way Restore does. Closing it again leaves the marker alone.
        ...(status !== 'closed' && existing.endReason === 'spam' ? SPAM_MARKER_CLEARED : {}),
      })
      .where(eq(conversations.id, conversationId))
      .returning()
    if (updated.status !== previous) {
      // A reply can reopen the chat before the worker sees the close.
      // Record the boundary under the same lock that serializes replies.
      let origin: ConversationStatusOrigin | undefined = attribution
      if (
        status === 'closed' &&
        actor.principalType === 'service' &&
        (attribution?.workflowRunId || !attribution?.assistantResolution)
      ) {
        const { publicReplyCount } = await import('../workflows/workflow-silence')
        origin = {
          ...attribution,
          closeReplies: await publicReplyCount(tx, conversationId),
        }
      }
      await settleConversationSnooze(tx, updated, previous)
      await emitConversationStatusChanged(actor, updated, previous, origin, tx)
    }
    const notice =
      status === 'closed' && previous !== 'closed'
        ? await storeSystemMessage(
            tx,
            conversationId,
            channelCloseSystemCopy(updated.channel).ended,
            { kind: 'chat_ended' },
            { workflowName: attribution?.workflowName }
          )
        : null
    return { previous, updated, notice }
  }
  const { previous, updated, notice } = opts?.tx ? await save(opts.tx) : await db.transaction(save)
  const publish = () => {
    if (notice) publishSystemMessage(conversationId, notice)
    return publishStatusChange(updated, previous, actor, attribution, lifecycle)
  }
  if (opts?.tx) await afterCommit(publish)
  else await publish()
  return updated
}

async function publishStatusChange(
  updated: Conversation,
  previous: ConversationStatus,
  actor: Actor,
  attribution?: SystemNoticeAttribution,
  lifecycle?: 'closed' | 'auto_closed'
) {
  const { id: conversationId, status } = updated
  if (status !== previous && previous === 'closed') {
    await emitSystemMessage(
      conversationId,
      channelCloseSystemCopy(updated.channel).reopened,
      { kind: 'chat_reopened' },
      { workflowName: attribution?.workflowName }
    )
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
  opts?: ConversationWriteOptions
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const { updated } = await guardedWrite(conversationId, actor, opts, () => ({
    status: 'snoozed',
    snoozedUntil: until,
    resolvedAt: null,
  }))
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  await emitSnoozeSystemMessage(conversationId, actor.principalId, until)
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
  const actor = systemActor()
  let woken = 0
  let cursor: ConversationId | undefined
  for (;;) {
    const previous = cursor
    try {
      const conversation = await db.transaction(async (tx) => {
        const [due] = await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(
              eq(conversations.status, 'snoozed'),
              isNotNull(conversations.snoozedUntil),
              lte(conversations.snoozedUntil, now),
              cursor ? gt(conversations.id, cursor) : undefined
            )
          )
          .orderBy(conversations.id)
          .limit(1)
          .for('no key update', { skipLocked: true })
        if (!due) return null
        // Leave a failed timer for the next sweep, even when its write rolls back.
        cursor = due.id
        const [row] = await tx
          .update(conversations)
          .set({ status: 'open', snoozedUntil: null, updatedAt: new Date() })
          .where(eq(conversations.id, due.id))
          .returning()
        await settleConversationSnooze(tx, row, 'snoozed')
        await emitConversationStatusChanged(actor, row, 'snoozed', undefined, tx)
        return row
      })
      if (!conversation) break
      woken++
      const dto = await conversationToDTO(conversation, 'agent')
      await publishConversationUpdate(conversation.id, dto)
    } catch (err) {
      if (cursor === previous) throw err
      log.warn({ err, conversation_id: cursor }, 'snooze wake failed')
    }
  }
  return { woken }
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
  const { existing, updated } = await guardedWrite(conversationId, actor, undefined, (_, now) => ({
    status: 'closed',
    resolvedAt: now,
    endReason: reason,
    endNote: note?.trim() ? note.trim().slice(0, MAX_END_NOTE_LENGTH) : null,
    spamReason: reason === 'spam' ? 'manual' : null,
  }))
  const previous = existing.status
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
  const { existing, updated } = await guardedWrite(conversationId, actor, undefined, (row, now) => {
    if (row.endReason !== 'spam') {
      throw new ValidationError('VALIDATION_ERROR', 'Conversation is not marked as spam')
    }
    return {
      status: 'open',
      resolvedAt: null,
      ...SPAM_MARKER_CLEARED,
      ...(row.inboundRoutingHeld ? { inboundRoutingHeld: false, waitingSince: now } : {}),
    }
  })
  // Team-only marker: the customer already saw the thread end; the restore is
  // an inbox-hygiene event, not a customer-facing lifecycle change.
  await emitSystemMessage(conversationId, 'Conversation restored from spam', undefined, {
    internal: true,
  })
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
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
  const updated = await db.transaction(async (tx) => {
    const existing = await loadConversationOr404(conversationId, tx)
    if (existing.status === 'closed' || existing.endReason !== null) return null
    const now = new Date()
    const [row] = await tx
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
    await settleConversationSnooze(tx, row, existing.status)
    await emitConversationStatusChanged(systemActor(), row, existing.status, undefined, tx)
    return row
  })
  if (!updated) return false
  await emitSystemMessage(conversationId, 'Conversation auto-filed as spam', undefined, {
    internal: true,
  })
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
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
  try {
    const notice = await storeSystemMessage(db, conversationId, content, systemEvent, opts)
    publishSystemMessage(conversationId, notice)
  } catch (err) {
    log.warn({ err }, 'emit system message failed')
  }
}

// Return the broadcast to the transaction owner. A rolled-back link must
// never appear on the visitor's live timeline.
export async function stageSystemMessage(
  tx: Transaction,
  conversationId: ConversationId,
  content: string,
  event: ConversationSystemEvent
) {
  const notice = await storeSystemMessage(tx, conversationId, content, event)
  return () => publishSystemMessage(conversationId, notice)
}

type StoredSystemNotice = { message: ConversationMessage; internal: boolean }

async function storeSystemMessage(
  executor: Transaction | typeof db,
  conversationId: ConversationId,
  content: string,
  systemEvent?: ConversationSystemEvent,
  opts?: { internal?: boolean; workflowName?: string }
): Promise<StoredSystemNotice> {
  const internal = opts?.internal === true
  const attributedEvent = systemEvent
    ? withWorkflowAttribution(systemEvent, opts?.workflowName)
    : systemEvent
  const [message] = await executor
    .insert(conversationMessages)
    .values({
      conversationId,
      // Author-less: a system event isn't sent by a person.
      principalId: null,
      senderType: 'system',
      content,
      isInternal: internal,
      createdAt: messageCreatedAt,
      // The structured event lets clients localize the notice; `content` stays
      // as the stored (English) fallback for legacy rows / unknown kinds.
      metadata: attributedEvent ? { systemEvent: attributedEvent } : null,
    })
    .returning()
  // Keep the requested audience with the notice through commit. A partial
  // result from the insert must never widen a team-only broadcast.
  return { message, internal }
}

function publishSystemMessage(
  conversationId: ConversationId,
  { message, internal }: StoredSystemNotice
) {
  try {
    const event = { kind: 'message' as const, conversationId, message: toMessageDTO(message, null) }
    if (internal || message.isInternal) publishAgentConversationEvent(event)
    else publishConversationEvent(conversationId, event)
  } catch (err) {
    // These notices are already committed. A disconnected inbox can reload them.
    log.warn({ err }, 'publish system message failed')
  }
}

async function assignmentName(executor: Transaction | typeof db, agentPrincipalId: PrincipalId) {
  const [agent] = await executor
    .select({ displayName: principal.displayName })
    .from(principal)
    .where(eq(principal.id, agentPrincipalId))
    .limit(1)
  return agent?.displayName ?? 'an agent'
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
    name = await assignmentName(db, agentPrincipalId)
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
  await assignRoutedConversation(conversation, { fallback: source })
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
    handoff,
  }: {
    prev?: ScopedRow
    fallback?: 'email' | 'handoff'
    handoff?: { involvementId: AssistantInvolvementId; lease: SQL }
  } = {}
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
  const claim = (executor: Transaction | typeof db) =>
    executor
      .update(conversations)
      .set({ assignedAgentPrincipalId: assignedPrincipalId, updatedAt: new Date() })
      .where(
        and(
          eq(conversations.id, conversation.id),
          fallback || (conversation.channel === 'email' && !conversation.assignedTeamId)
            ? and(isNull(conversations.assignedTeamId), eq(conversations.status, 'open'))
            : undefined,
          handoff ? sql`exists(select 1 from job_queue where ${handoff.lease})` : undefined,
          hasNoCurrentOwnerSql(conversations.assignedAgentPrincipalId)
        )
      )
      .returning()
  // Both handoff paths retry only while the chat is unassigned. Keep
  // the notice and event in the same transaction as the owner.
  if (handoff || fallback === 'handoff') {
    const result = await db.transaction(async (tx) => {
      const [now] = await tx
        .select()
        .from(conversations)
        .where(eq(conversations.id, conversation.id))
        .for('no key update')
      if (now?.status !== 'open' || now.assignedTeamId !== conversation.assignedTeamId) return null
      // Only the direct handoff holds a lease on an AI turn.
      if (handoff) {
        const { getLatestInvolvement } = await import('../assistant/assistant.involvement')
        const latest = await getLatestInvolvement(now.id, tx)
        if (latest?.id !== handoff.involvementId || latest.status !== 'handed_off') return null
      }
      const [assigned] = await claim(tx)
      if (!assigned) return null

      const name = await assignmentName(tx, assignedPrincipalId)
      const notice = await storeSystemMessage(
        tx,
        assigned.id,
        `Conversation assigned to ${name}`,
        { kind: 'assigned', agentName: name },
        { internal: true }
      )
      await writeEventsToOutbox(tx, (collect) =>
        emitConversationAssigned(
          systemActor(),
          assigned,
          null,
          assigned.assignedTeamId ?? null,
          collect
        )
      )
      return { assigned, notice }
    })
    if (!result) return null
    publishSystemMessage(result.assigned.id, result.notice)
    await publishConversationUpdate(
      result.assigned.id,
      await conversationToDTO(result.assigned, 'agent'),
      prev
    )
    return assignedPrincipalId
  }

  const [assigned] = await claim(db)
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

type AssignmentOptions = ConversationWriteOptions & {
  onTarget?: (tx: Transaction, missing: 'missing_agent' | 'missing_team' | null) => Promise<void>
}

/** Agent action: (re)assign a conversation, or pass null to unassign. */
export async function assignConversation(
  conversationId: ConversationId,
  agentPrincipalId: PrincipalId | null,
  actor: Actor,
  attribution?: SystemNoticeAttribution,
  opts?: AssignmentOptions & { expectedAgentId?: PrincipalId | null; unlessClosed?: boolean }
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const checkAssignee = agentPrincipalId
    ? await prepareConversationAssignee(agentPrincipalId, actor)
    : null
  const { existing, updated } = await db.transaction(async (tx) => {
    const target =
      agentPrincipalId && opts?.onTarget
        ? await lockWorkflowAssignee(tx, agentPrincipalId)
        : undefined
    const existing = await loadConversationForWrite(conversationId, actor, opts, tx)
    opts?.beforeWrite?.(existing)

    if (opts?.unlessClosed && existing.status === 'closed') return { existing }
    if (
      opts?.expectedAgentId !== undefined &&
      opts.expectedAgentId !== existing.assignedAgentPrincipalId
    )
      return { existing }
    // Re-selecting the current assignee (or unassigning an unassigned thread) is
    // a no-op: no system message, no events, no triage-wake.
    const same = (existing.assignedAgentPrincipalId ?? null) === agentPrincipalId
    if (checkAssignee && opts?.onTarget) {
      const missing = await checkAssignee(tx, target)
      if (missing || !same) await opts.onTarget(tx, missing ?? null)
      if (missing) return { existing }
    } else if (checkAssignee && !same) await checkAssignee(tx)
    if (same) return { existing }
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
    if (wake) {
      await settleConversationSnooze(tx, row, existing.status)
      await emitConversationStatusChanged(actor, row, existing.status, undefined, tx)
    }
    await recordAssignment(tx, actor, existing, row)
    return { existing, updated: row }
  })
  if (!updated) return existing
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto, conversationScopeOf(existing))
  if (agentPrincipalId) {
    await emitAssignmentSystemMessage(conversationId, agentPrincipalId, attribution)
  }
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
  opts?: AssignmentOptions & {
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
  async function missingTeam(tx: Transaction) {
    if (!teamId || !opts?.onTarget) return false
    // Round-robin can also update the team cursor in this transaction.
    const [target] = await tx
      .select({ id: teams.id })
      .from(teams)
      .where(and(eq(teams.id, teamId), isNull(teams.deletedAt)))
      .for('no key update')
    if (target) return false
    if (!isTypeId(teamId, 'team')) throw new NotFoundError('TEAM_NOT_FOUND', 'Team not found')
    await opts.onTarget(tx, 'missing_team')
    return true
  }

  async function skip(tx: Transaction, current: Conversation) {
    if (opts?.teamWatch?.afterWait) {
      const reason = await teamSkipReason(tx, current, opts.teamWatch, !!opts.onlyIfNoTeam)
      if (reason) {
        opts.teamWatch.onSkip(reason)
        return true
      }
    } else if (opts?.onlyIfNoTeam && current.assignedTeamId) return true
    if ((current.assignedTeamId ?? null) === teamId) {
      // Re-selecting this owner would otherwise claim assignment priority.
      await missingTeam(tx)
      return true
    }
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
    // Distribution is tentative. A workflow decides under the final lock.
    team = opts?.onTarget ? await findTeam(teamId) : await getTeam(teamId)
    if (
      team &&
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
      opts?.beforeWrite?.(existing)
      if (
        (await skip(tx, existing)) ||
        (pick &&
          opts?.expectedAgentId !== undefined &&
          opts.expectedAgentId !== existing.assignedAgentPrincipalId)
      )
        return { existing }

      if (await missingTeam(tx)) return { existing }
      await opts?.onTarget?.(tx, null)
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
      if (wake) {
        await settleConversationSnooze(tx, row, existing.status)
        await emitConversationStatusChanged(actor, row, existing.status, undefined, tx)
      }
      await recordAssignment(tx, actor, existing, row)
      await recordTeamChange(tx, row, opts?.teamWatch?.runId)
      return { existing, updated: row }
    })
  // Preserve the team-only fallback. Only a cursor failure can take
  // this path, after the attempted assignment has rolled back.
  const { existing, updated } = await commit(distributedAgentId).catch((err: unknown) => {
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
  opts?: ConversationWriteOptions
): Promise<Conversation> {
  const decision = canActAsAgent(actor)
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  const { existing, updated } = await guardedWrite(conversationId, actor, opts, (row) => {
    const wake = shouldWakeSnoozedOnTriage(
      row.status,
      actor.principalId,
      row.assignedAgentPrincipalId
    )
    return { priority, ...(wake ? { status: 'open' as const, snoozedUntil: null } : {}) }
  })
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)
  if (updated.priority !== existing.priority) {
    await emitPriorityChangeSystemMessage(conversationId, actor.principalId, updated.priority)
    void emitConversationPriorityChanged(actor, updated, existing.priority)
  }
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
    // A starting workflow locks the conversation, then the message. Take
    // them in the same order here, or the two can deadlock.
    // Recheck the parent under the lock, including access through a paired
    // ticket, or through a share that may have been removed a moment ago.
    let locked: MessageParent
    let lockedAccess = { participant: false }
    try {
      locked = await assertMessageParentVisible(message, actor, tx)
    } catch (err) {
      const shared =
        err instanceof NotFoundError && access.participant
          ? await sharedTicketConversation(conversationId, actor, tx)
          : null
      if (!shared) throw err
      locked = { kind: 'conversation', conversationId, conversation: shared }
      lockedAccess = { participant: true }
    }
    if (locked.kind !== 'conversation')
      throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
    const allowed = canDeleteMessage(
      actor,
      { ...authored, parent: permissionParentOf(locked) },
      locked.conversation,
      lockedAccess
    )
    if (!allowed.allowed) throw new ForbiddenError('FORBIDDEN', allowed.reason)
    return locked.conversation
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

// A retry sees the new score and cannot reconstruct the old one. Write
// its private timeline entry while the previous value is still locked.
async function storeCsatNotices(
  tx: Transaction,
  row: Conversation,
  previousRating: number | null,
  commentChanged: boolean
): Promise<StoredSystemNotice[]> {
  const notices: StoredSystemNotice[] = []
  const rating = row.csatRating
  if (rating !== null && rating !== previousRating) {
    const content =
      previousRating === null
        ? `The customer rated this conversation ${csatWord(rating)} (${rating} out of 5)`
        : `The customer changed their rating from ${csatWord(previousRating)} to ${csatWord(rating)} (${rating} out of 5)`
    notices.push(
      await storeSystemMessage(
        tx,
        row.id,
        content,
        { kind: 'csat_submitted', rating },
        { internal: true }
      )
    )
  }
  if (commentChanged && row.csatComment) {
    notices.push(
      await storeSystemMessage(
        tx,
        row.id,
        `The customer commented: "${row.csatComment}"`,
        undefined,
        { internal: true }
      )
    )
  }
  return notices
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
  validateRating(rating, comment)
  await ratingConversation(conversationId, actor)

  // Lock the row and read its pre-update CSAT state in the same transaction so
  // the once-per-survey decisions are atomic. The widget fires the rating POST
  // without awaiting it, so a racing comment POST must serialize behind this
  // SELECT ... FOR UPDATE instead of both seeing a null rating and each emitting
  // conversation.csat_submitted.
  const { updated, savedRating } = await db.transaction(async (tx) => {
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
    if (!prev) throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
    const change = ratingChange(prev, rating, comment, opts.allowChange)
    const [updated] = await tx
      .update(conversations)
      .set({ ...change.values, updatedAt: new Date() })
      .where(eq(conversations.id, conversationId))
      .returning()
    const savedRating = await storeRatingEvents(tx, actor, updated, change)
    return { updated, savedRating }
  })
  await publishRating(updated, savedRating)
}

function validateRating(rating: number | undefined, comment: string | undefined) {
  if (rating !== undefined && (!Number.isInteger(rating) || rating < 1 || rating > 5)) {
    throw new ValidationError('VALIDATION_ERROR', 'Rating must be between 1 and 5')
  }
  if (rating === undefined && !comment?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'A rating or a comment is required')
  }
}

async function ratingConversation(conversationId: ConversationId, actor: Actor, tx?: Transaction) {
  const conversation = await assertConversationViewable(conversationId, actor, tx)
  if (actor.principalId !== conversation.visitorPrincipalId) {
    throw new ForbiddenError('FORBIDDEN', 'Only the visitor can rate this conversation')
  }
  return conversation
}

/** Compute both the update and its once-only notifications from the
 * locked row, whether this is a standalone rating or a reply in chat. */
function ratingChange(
  previous: Pick<Conversation, 'status' | 'csatRating' | 'csatComment' | 'csatSubmittedAt'>,
  rating: number | undefined,
  comment: string | undefined,
  allowChange = false
) {
  if (previous.status !== 'closed') {
    throw new ConflictError(
      CSAT_CONVERSATION_OPEN,
      'This conversation is still open. It can be rated once it is resolved.'
    )
  }
  const trimmedComment = comment?.trim().slice(0, 2000) || undefined
  const next = nextCsatRating(previous.csatRating, rating, {
    replace: allowChange && trimmedComment === undefined,
  })
  if (next === null) {
    throw new ValidationError('VALIDATION_ERROR', 'Rate the conversation before commenting')
  }

  return {
    values: {
      csatRating: next,
      ...(trimmedComment !== undefined ? { csatComment: trimmedComment } : {}),
      csatSubmittedAt: previous.csatSubmittedAt ?? new Date(),
    },
    commentJustAdded: trimmedComment !== undefined && previous.csatComment == null,
    previousRating: previous.csatRating,
    commentChanged: trimmedComment !== undefined && trimmedComment !== previous.csatComment,
  }
}

async function storeRatingEvents(
  tx: Transaction,
  actor: Actor,
  updated: Conversation,
  change: ReturnType<typeof ratingChange>,
  messageEventId?: EvtId
) {
  const { previousRating, commentChanged, commentJustAdded } = change
  if (previousRating === null)
    await emitConversationCsatSubmitted(actor, updated, tx, messageEventId)
  else if (previousRating !== updated.csatRating)
    await emitConversationCsatChanged(actor, updated, previousRating, tx)
  if (commentJustAdded) await emitConversationCsatCommentAdded(actor, updated, tx)
  const timelineMessages = await storeCsatNotices(tx, updated, previousRating, commentChanged)
  return { previousRating, timelineMessages }
}

async function publishRating(
  updated: Conversation,
  { previousRating, timelineMessages }: Awaited<ReturnType<typeof storeRatingEvents>>
) {
  const conversationId = updated.id
  // Surface the rating to the agent inbox live (agent-only fields stripped for
  // the visitor). This fires on every call so a follow-up comment still lands.
  const dto = await conversationToDTO(updated, 'agent')
  await publishConversationUpdate(conversationId, dto)

  // The inbox must never see a notice for a rolled-back rating.
  for (const notice of timelineMessages) publishSystemMessage(conversationId, notice)

  const stored = updated.csatRating ?? 0
  if (previousRating !== null && previousRating !== stored && updated.csatSubmittedAt) {
    // A changed score follows the same outcome rule as a first one, so the AI
    // agent's resolution never stays confirmed by a rating since taken back.
    try {
      const { reconcileResolutionAfterCsatChange } =
        await import('@/lib/server/domains/assistant/assistant.involvement')
      await reconcileResolutionAfterCsatChange(conversationId, stored, updated.csatSubmittedAt)
      return
    } catch (err) {
      log.warn({ err }, 'reconcile assistant resolution after csat change failed')
    }
  }

  // First submissions leave confirmation to the worker. Keep the score
  // visible promptly. The saved event can recover both writes on restart.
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
  beforeWrite?: (current: Conversation) => void
  waiting: boolean
  /** A queued workflow advances past the reply in this same transaction. */
  onInserted?: (
    tx: Transaction,
    messageId: ConversationMessageId,
    current: Conversation
  ) => Promise<void>
  /** Runs once the insert commits, before the fallible realtime updates. */
  onCommitted?: () => void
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
    const [existing] = await tx
      .select()
      .from(conversations)
      .where(eq(conversations.id, conversationId))
      .for(opts.onlyIf || opts.beforeWrite ? 'update' : 'no key update')
    if (!existing) throw new NotFoundError('CONVERSATION_NOT_FOUND', 'Conversation not found')
    opts.beforeWrite?.(existing)
    if (opts.onlyIf && !(await opts.onlyIf(tx))) return null
    const [message] = await tx
      .insert(conversationMessages)
      .values({
        conversationId,
        principalId: author.principalId,
        senderType: 'agent',
        createdAt: messageCreatedAt,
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
    await settleConversationSnooze(tx, updated, existing.status, new Date())
    // Recovery skips committed replies, including assistant handoffs.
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
    await opts.onInserted?.(tx, message.id, updated)
    return { conversation: updated, message }
  })
  if (!txResult) return null
  opts.onCommitted?.()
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
  author: ConversationAuthorInput,
  tx: Transaction
) {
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
  const [message] = await tx
    .insert(conversationMessages)
    .values({
      createdAt: messageCreatedAt,
      conversationId,
      principalId: author.principalId,
      senderType: 'agent',
      isInternal: true,
      content,
    })
    .returning()
  const messageDTO = toMessageDTO(message, authorFromInput(author), author.principalId)
  return () =>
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
  const message = await insertAssistantNote(
    conversationId,
    author.principalId,
    `Waiting for a teammate to confirm: ${pendingAction.summary}`,
    { assistantPendingAction: pendingAction }
  )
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
 * Part of the assistant's handoff transaction. The caller publishes only
 * after commit. Routing and classification can continue on a new worker.
 */
export async function stageAssistantHandoff(
  tx: Transaction,
  conversationId: ConversationId,
  assistantId: PrincipalId
) {
  const existing = await loadConversationOr404(conversationId, tx)
  const [updated] = await tx
    .update(conversations)
    .set({
      status: 'open',
      assignedAgentPrincipalId: sql`CASE WHEN ${eq(conversations.assignedAgentPrincipalId, assistantId)} THEN NULL ELSE ${conversations.assignedAgentPrincipalId} END`,
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversationId))
    .returning()
  await settleConversationSnooze(tx, updated, existing.status)
  const notice = await storeSystemMessage(tx, conversationId, 'Connecting you to the team', {
    kind: 'assistant_handoff',
  })
  return {
    team: updated.assignedTeamId,
    publish: async () => {
      publishSystemMessage(conversationId, notice)
      // Routing may already have completed on another worker.
      const current = await loadConversationOr404(conversationId)
      await publishConversationUpdate(conversationId, await conversationToDTO(current, 'agent'))
    },
  }
}

export async function routeHandoff(
  conversation: Conversation,
  involvementId: AssistantInvolvementId,
  lease: SQL
) {
  if (await currentOwnerOf(conversation.assignedAgentPrincipalId)) return
  await assignRoutedConversation(conversation, { handoff: { involvementId, lease } })
}
