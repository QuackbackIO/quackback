/**
 * Conversation → webhook event bridge. Maps conversation/message rows to sanitized
 * event payloads on the shared event bus. Transactional callers record their events
 * with the change. Other producers still dispatch after commit.
 *
 * Conversation authors carry no userId (ConversationAuthorInput), so the EventActor is built
 * from actor.principalType rather than reusing buildEventActor (which keys on
 * userId). Synthetic anonymous emails are stripped via realEmail() everywhere
 * an email surfaces.
 */
import type { CollectEvent, SurveyOrigin } from '@/lib/server/events/outbox-dispatch'
import type { ConversationId, EvtId, SlaPolicyId } from '@quackback/ids'
import type { Conversation, ConversationMessage, Transaction } from '@/lib/server/db'
import type { Actor } from '@/lib/server/policy/types'
import type { ConversationAuthorInput } from './conversation.types'
import type {
  EventActor,
  EventConversationData,
  EventConversationRef,
  ConversationStatusOrigin,
  EventMessageData,
} from '@/lib/server/events/types'
import { realEmail } from '@/lib/shared/anonymous-email'
import { mentionDirectivesToText } from '@/lib/server/markdown-tiptap'
import { isTestCustomer } from '@/lib/server/test-data'
import {
  dispatchConversationCreated,
  dispatchConversationStatusChanged,
  dispatchConversationAssigned,
  dispatchConversationPriorityChanged,
  dispatchConversationCsatSubmitted,
  dispatchConversationCsatCommentAdded,
  dispatchConversationCsatChanged,
  dispatchMessageCreated,
  dispatchMessageNoteCreated,
  dispatchMessageDeleted,
  dispatchMessageUpdated,
} from '@/lib/server/events/dispatch'
import { logger } from '@/lib/server/logger'
import { makeSafeDispatch } from '@/lib/server/events/safe-dispatch'

const log = logger.child({ component: 'conversation-webhooks' })
const safe = makeSafeDispatch(log)

function toEventActor(actor: Actor, author?: ConversationAuthorInput | null): EventActor {
  const principalId = actor.principalId ?? undefined
  const displayName = author?.displayName ?? undefined
  if (actor.principalType === 'service') {
    return { type: 'service', principalId, displayName }
  }
  return {
    type: 'user',
    principalId,
    email: realEmail(author?.email ?? null) ?? undefined,
    displayName,
  }
}

function conversationData(c: Conversation): EventConversationData {
  return {
    id: c.id,
    status: c.status,
    channel: c.channel,
    priority: c.priority,
    subject: c.subject ?? null,
    visitorPrincipalId: c.visitorPrincipalId,
    visitorEmail: realEmail(c.visitorEmail),
    assignedAgentPrincipalId: c.assignedAgentPrincipalId ?? null,
    assignedTeamId: c.assignedTeamId ?? null,
    createdAt: c.createdAt.toISOString(),
    lastMessageAt: c.lastMessageAt.toISOString(),
    resolvedAt: c.resolvedAt ? c.resolvedAt.toISOString() : null,
  }
}

function conversationRef(c: Conversation): EventConversationRef {
  return {
    id: c.id,
    status: c.status,
    channel: c.channel,
    priority: c.priority,
    assignedTeamId: c.assignedTeamId ?? null,
  }
}

function messageData(
  m: ConversationMessage,
  author: ConversationAuthorInput,
  conversation: Conversation
): EventMessageData {
  return {
    id: m.id,
    conversationId: conversation.id,
    senderType: m.senderType as 'visitor' | 'agent',
    authorPrincipalId: m.principalId ?? null,
    authorName: author.displayName ?? null,
    authorEmail: realEmail(author.email ?? null),
    // The same text the ticket events carry: a teammate mention as `@Label`,
    // never the directive holding the principal id.
    content: mentionDirectivesToText(m.content),
    createdAt: m.createdAt.toISOString(),
    // Stored metadata is written by the server only: a block reply is kept
    // there only after it matched a block on this conversation.
    blockReplyKind: m.metadata?.blockReply?.kind ?? null,
  }
}

async function applyDefaultSla(conversation: Conversation) {
  // Apply before dispatch so a workflow's later apply_sla still wins the stamp.
  await safe('conversation.created.default-sla', async () => {
    const { getDefaultSlaPolicySettings } =
      await import('@/lib/server/domains/settings/settings.sla-default')
    const { applySlaToConversation } = await import('@/lib/server/domains/sla/sla.service')
    const { policyId } = await getDefaultSlaPolicySettings()
    if (!policyId || (await isTestCustomer(conversation.visitorPrincipalId))) return
    await applySlaToConversation(conversation.id as ConversationId, policyId as SlaPolicyId)
  })
}

/** Persist both triggers before acknowledging a visitor send. An opening
 * conversation needs its routing and default SLA before a rule runs. A
 * rating must be recorded before a rule can act on it. Give the sender
 * time to finish those steps outside the message transaction. A crash
 * during setup can delay delivery by at most the hold interval. */
export async function recordVisitorEvents(
  tx: Transaction,
  actor: Actor,
  author: ConversationAuthorInput,
  message: ConversationMessage,
  conversation: Conversation,
  isFirstMessage: boolean,
  considerAssistant: boolean
) {
  const { emit, EventDeliveryHold } = await import('@/lib/server/events/emit')
  const { conversationCreated } = await import('@/lib/server/events/catalogue/conversation')
  const { messageCreated } = await import('@/lib/server/events/catalogue/message')
  const hold =
    isFirstMessage || message.metadata?.blockReply?.kind === 'csat'
      ? new EventDeliveryHold(new Date(Date.now() + 30_000))
      : undefined
  const input = {
    entityId: conversation.id,
    actor: {
      type: actor.principalType === 'service' ? ('service' as const) : ('user' as const),
      id: actor.principalId ?? undefined,
    },
    hold,
  }
  const openingId = isFirstMessage
    ? await emit(tx, conversationCreated, {
        ...input,
        dedupeKey: `conversation.created:${conversation.id}`,
        payload: { conversation: conversationData(conversation) },
      })
    : undefined
  const messageEventId = await emit(tx, messageCreated, {
    ...input,
    dedupeKey: `message.created:${message.id}`,
    payload: {
      message: messageData(message, author, conversation),
      conversation: conversationRef(conversation),
      isFirstMessage,
    },
  })
  const deferred =
    considerAssistant &&
    (await import('../workflows/workflow-assistant-turn').then((m) =>
      m.deferAutomaticTurn(tx, conversation.id, message.id, messageEventId, openingId)
    ))
  const release = hold
    ? async () => {
        if (isFirstMessage) await applyDefaultSla(conversation)
        await safe('visitor.events.release', () => hold.release())
      }
    : undefined
  return { release, deferred, messageEventId }
}

/** Persist both triggers with a conversation a teammate opens. Hold them
 * until its default SLA is set, as for a customer's opening message. */
export async function recordTeammateOpening(
  tx: Transaction,
  actor: Actor,
  author: ConversationAuthorInput,
  message: ConversationMessage,
  conversation: Conversation
) {
  const { emit, EventDeliveryHold } = await import('@/lib/server/events/emit')
  const { conversationCreated } = await import('@/lib/server/events/catalogue/conversation')
  const { messageCreated } = await import('@/lib/server/events/catalogue/message')
  const hold = new EventDeliveryHold(new Date(Date.now() + 30_000))
  const input = {
    entityId: conversation.id,
    actor: {
      type: actor.principalType === 'service' ? ('service' as const) : ('user' as const),
      id: actor.principalId ?? undefined,
    },
    hold,
  }
  await emit(tx, conversationCreated, {
    ...input,
    dedupeKey: `conversation.created:${conversation.id}`,
    payload: { conversation: conversationData(conversation) },
  })
  await emit(tx, messageCreated, {
    ...input,
    dedupeKey: `message.created:${message.id}`,
    payload: {
      message: messageData(message, author, conversation),
      conversation: conversationRef(conversation),
      // Only a customer's first message rings the team bell.
      isFirstMessage: false,
    },
  })
  return async () => {
    await applyDefaultSla(conversation)
    await safe('teammate.events.release', () => hold.release())
  }
}

export async function emitConversationCreated(
  actor: Actor,
  author: ConversationAuthorInput,
  conversation: Conversation,
  routeAfterWorkflows = false
): Promise<boolean> {
  await applyDefaultSla(conversation)
  let deferred = false
  await safe('conversation.created', async () => {
    await dispatchConversationCreated(
      toEventActor(actor, author),
      conversationData(conversation),
      routeAfterWorkflows
    )
    deferred = routeAfterWorkflows
  })
  return deferred
}

export async function emitMessageCreated(
  actor: Actor,
  author: ConversationAuthorInput,
  message: ConversationMessage,
  conversation: Conversation,
  // Whether this is the conversation's first message — meaningful only for a
  // visitor-sent message (drives the team bell's anti-spam gate, WO-3 slice
  // 5); the caller knows it at send time, so it's threaded through rather
  // than re-derived here.
  isFirstMessage: boolean,
  collect?: CollectEvent
): Promise<void> {
  const write = () =>
    dispatchMessageCreated(
      toEventActor(actor, author),
      messageData(message, author, conversation),
      conversationRef(conversation),
      isFirstMessage,
      collect
    )
  if (collect) return write()
  await safe('message.created', write)
}

export async function emitMessageNoteCreated(
  actor: Actor,
  author: ConversationAuthorInput,
  message: ConversationMessage,
  conversation: Conversation,
  tx?: Transaction
): Promise<void> {
  const write = () =>
    dispatchMessageNoteCreated(
      toEventActor(actor, author),
      messageData(message, author, conversation),
      conversationRef(conversation),
      tx
    )
  if (tx) return write()
  await safe('message.note_created', write)
}

export async function emitMessageDeleted(
  actor: Actor,
  message: ConversationMessage,
  conversation: Conversation
): Promise<void> {
  await safe('message.deleted', () =>
    dispatchMessageDeleted(
      toEventActor(actor),
      { id: message.id, conversationId: conversation.id },
      conversationRef(conversation)
    )
  )
}

export async function emitMessageUpdated(
  actor: Actor,
  author: ConversationAuthorInput,
  message: ConversationMessage,
  conversation: Conversation
): Promise<void> {
  await safe('message.updated', () =>
    dispatchMessageUpdated(
      toEventActor(actor, author),
      messageData(message, author, conversation),
      conversationRef(conversation),
      (message.editedAt ?? new Date()).toISOString()
    )
  )
}

export async function emitConversationStatusChanged(
  actor: Actor,
  conversation: Conversation,
  previousStatus: string,
  origin?: ConversationStatusOrigin,
  tx?: Transaction
): Promise<void> {
  const write = () =>
    dispatchConversationStatusChanged(
      toEventActor(actor),
      conversationRef(conversation),
      previousStatus,
      conversation.status,
      origin,
      tx
    )
  // A transactional producer must roll back on failure. Other status
  // producers still dispatch after commit and use the best-effort path.
  if (tx) return write()
  await safe('conversation.status_changed', write)
}

export async function emitConversationAssigned(
  actor: Actor,
  conversation: Conversation,
  previousAgentPrincipalId: string | null,
  previousTeamId: string | null,
  collect?: CollectEvent
): Promise<void> {
  const write = () =>
    dispatchConversationAssigned(
      toEventActor(actor),
      conversationRef(conversation),
      conversation.assignedAgentPrincipalId ?? null,
      previousAgentPrincipalId,
      conversation.assignedTeamId ?? null,
      previousTeamId,
      collect
    )
  if (collect) return write()
  await safe('conversation.assigned', write)
}

export async function emitConversationPriorityChanged(
  actor: Actor,
  conversation: Conversation,
  previousPriority: string
): Promise<void> {
  await safe('conversation.priority_changed', () =>
    dispatchConversationPriorityChanged(
      toEventActor(actor),
      conversationRef(conversation),
      previousPriority,
      conversation.priority
    )
  )
}

export async function emitConversationCsatSubmitted(
  actor: Actor,
  conversation: Conversation,
  tx?: Transaction,
  messageEventId?: EvtId
): Promise<void> {
  // Only emit for an actually-submitted rating; never fabricate a 0/no-timestamp event.
  if (conversation.csatRating == null || conversation.csatSubmittedAt == null) return
  const { csatRating, csatSubmittedAt } = conversation
  const write = async () => {
    // recordCsat holds the chat lock through the submission and its event.
    let survey: SurveyOrigin | undefined
    if (tx) {
      const { countSurveyMessages } = await import('../assistant/assistant.survey')
      survey = {
        ...(messageEventId ? { causationId: messageEventId } : {}),
        surveyMessageCount: await countSurveyMessages(tx, conversation.id),
      }
    }
    return dispatchConversationCsatSubmitted(
      toEventActor(actor),
      conversationRef(conversation),
      csatRating,
      // Comments have their own once-only event. Keeping this null prevents a
      // comment-first request from delivering the same text on both topics.
      null,
      csatSubmittedAt.toISOString(),
      tx,
      survey
    )
  }
  if (tx) return write()
  await safe('conversation.csat_submitted', write)
}

export async function emitConversationCsatCommentAdded(
  actor: Actor,
  conversation: Conversation,
  tx?: Transaction
): Promise<void> {
  // The optional follow-up comment is its own event so csat_submitted can stay
  // a once-per-survey signal. Only emit once the rating + comment are on file.
  if (
    conversation.csatRating == null ||
    conversation.csatSubmittedAt == null ||
    !conversation.csatComment
  ) {
    return
  }
  const { csatRating, csatComment, csatSubmittedAt } = conversation
  const write = () =>
    dispatchConversationCsatCommentAdded(
      toEventActor(actor),
      conversationRef(conversation),
      csatRating,
      csatComment,
      csatSubmittedAt.toISOString(),
      tx
    )
  if (tx) return write()
  await safe('conversation.csat_comment_added', write)
}

/**
 * The customer changed a rating already on file (the emailed rating link
 * allows it). csat_submitted stays once per survey; each real change is its
 * own event, carrying the rating it replaced.
 */
export async function emitConversationCsatChanged(
  actor: Actor,
  conversation: Conversation,
  previousRating: number,
  tx?: Transaction
): Promise<void> {
  if (conversation.csatRating == null || conversation.csatSubmittedAt == null) return
  if (conversation.csatRating === previousRating) return
  const { csatRating, csatSubmittedAt, updatedAt } = conversation
  const write = () =>
    dispatchConversationCsatChanged(
      toEventActor(actor),
      conversationRef(conversation),
      csatRating,
      previousRating,
      csatSubmittedAt.toISOString(),
      (updatedAt ?? new Date()).toISOString(),
      tx
    )
  if (tx) return write()
  await safe('conversation.csat_changed', write)
}
