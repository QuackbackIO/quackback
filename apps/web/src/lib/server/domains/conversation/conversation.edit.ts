/**
 * Edit a support message in place. Slack-shaped: only the author can change
 * the body, the row keeps its place in the thread, and `editedAt` is what the
 * "(edited)" mark reads. Customer-visible edits fan out to the visitor; an
 * internal note stays on the inbox channel.
 *
 * An email already delivered is not rewritten. A GitHub issue comment is
 * updated before the row is saved, so a failed remote write leaves the thread
 * unchanged.
 */
import {
  db,
  eq,
  and,
  isNull,
  notInArray,
  conversations,
  conversationMessages,
  conversationMessageMentions,
  type ConversationMessage,
  type ConversationMessageMetadata,
} from '@/lib/server/db'
import type { ConversationMessageId, PrincipalId, TicketId } from '@quackback/ids'
import { NotFoundError, ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { canEditMessage } from '@/lib/server/policy/conversation'
import type { Actor } from '@/lib/server/policy/types'
import type { TiptapContent } from '@/lib/shared/db-types'
import type {
  AgentConversationMessageDTO,
  ConversationMessageDTO,
} from '@/lib/shared/conversation/types'
import {
  publishAgentConversationEvent,
  publishConversationOnlyEvent,
  publishConversationUpdate,
  publishTicketEvent,
} from '@/lib/server/realtime/conversation-channels'
import {
  validateContent,
  preview,
  richMessageFallbackLabel,
  resolveMessageContent,
  toMessageDTO,
} from '@/lib/server/messages/message-core'
import { sanitizeTiptapContent } from '@/lib/server/sanitize-tiptap'
import { lockConversationForPreview, newestCustomerVisibleMessage } from './conversation.preview'
import { extractMentions } from '@/lib/server/domains/posts/extract-mentions'
import { assistantPrincipalIdOnce } from '@/lib/server/messages/assistant-principal'
import {
  assertMessageParentVisible,
  lockGitHubMessageForChange,
  permissionParentOf,
  type MessageParent,
} from './message-parent'
import { syncConversationMessageMentions } from './sync-conversation-mentions'
import {
  conversationToDTO,
  enrichMessagesForAgent,
  loadAuthors,
  fallbackAuthor,
} from './conversation.query'
import { emitMessageUpdated } from './conversation.webhooks'

async function toAgentDto(
  message: ConversationMessage,
  viewerPrincipalId: PrincipalId
): Promise<AgentConversationMessageDTO> {
  // Team-only, so the account name and the "via API" mark, as the thread shows.
  const author = message.principalId
    ? ((await loadAuthors([message.principalId], { preferAccountName: true })).get(
        message.principalId
      ) ?? fallbackAuthor(message.principalId))
    : null
  const suggestions = new Map()
  if (message.metadata?.postSuggestion) {
    suggestions.set(message.id, message.metadata.postSuggestion)
  }
  const pending = new Map()
  if (message.metadata?.assistantPendingAction) {
    pending.set(message.id, message.metadata.assistantPendingAction)
  }
  const translated = new Map()
  if (message.metadata?.translatedFrom) {
    translated.set(message.id, message.metadata.translatedFrom)
  }
  const [enriched] = await enrichMessagesForAgent(
    [toMessageDTO(message, author)],
    viewerPrincipalId,
    suggestions,
    pending,
    translated
  )
  return enriched
}

function withoutTranslatedFrom(
  metadata: ConversationMessageMetadata | null
): ConversationMessageMetadata | null {
  if (!metadata?.translatedFrom) return metadata
  const next: ConversationMessageMetadata = { ...metadata }
  delete next.translatedFrom
  return Object.keys(next).length > 0 ? next : null
}

function bodyUnchanged(
  message: ConversationMessage,
  content: string,
  contentJson: TiptapContent | null
): boolean {
  if (content !== message.content) return false
  const prev = message.contentJson ?? null
  const next = contentJson
  if (JSON.stringify(prev) === JSON.stringify(next)) return true
  // Opening a plain message in the rich editor and saving it untouched
  // synthesizes a doc. That is not an edit. A doc that adds an image or an
  // embed can keep the same text mirror, and that is an edit.
  return prev == null && richMessageFallbackLabel(next) === ''
}

/**
 * Ticket threads listen on the ticket channel, not the inbox's conversation
 * events, so an edit shown there needs its own push: to the message's ticket,
 * or to the customer ticket paired with its conversation.
 */
async function publishTicketThreadEdit(
  message: ConversationMessage
): Promise<{ ticketId: TicketId; message: ConversationMessageDTO } | null> {
  let ticketId = message.ticketId
  if (!ticketId && message.conversationId) {
    const { resolvePairTicketIdForConversation } =
      await import('@/lib/server/domains/tickets/pair-thread.service')
    ticketId = await resolvePairTicketIdForConversation(message.conversationId)
  }
  if (!ticketId) return null
  // The ticket channel is team-only: the author as the ticket thread shows it.
  const author = message.principalId
    ? ((await loadAuthors([message.principalId], { preferAccountName: true })).get(
        message.principalId
      ) ?? fallbackAuthor(message.principalId))
    : null
  const dto = toMessageDTO(message, author)
  publishTicketEvent(ticketId, { kind: 'ticket_message_updated', ticketId, message: dto })
  return { ticketId, message: dto }
}

/** Replace the body of a message the actor authored. */
export async function editConversationMessage(
  messageId: ConversationMessageId,
  rawContent: string,
  contentJson: TiptapContent | null,
  actor: Actor
): Promise<AgentConversationMessageDTO> {
  const { message, parent, viewerId } = await loadEditableMessage(messageId, actor)
  return applyEdit(message, parent, rawContent, contentJson, actor, viewerId)
}

/**
 * Rewrite a message an integration brought in from a remote comment, as that
 * integration's service principal, because the comment was edited where it
 * was written. `canEditMessage` refuses every service principal (nobody
 * rewrites someone else's words), so this narrower path accepts only the
 * principal's own live agent message, then saves and publishes exactly as an
 * edit does. The `ticket.reply_updated` it emits names that principal, which
 * outbound sync never sends back to the same integration.
 */
export async function editMirroredMessage(
  messageId: ConversationMessageId,
  rawContent: string,
  contentJson: TiptapContent | null,
  actor: Actor
): Promise<AgentConversationMessageDTO> {
  const [message] = await db
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.id, messageId))
    .limit(1)
  if (
    !message ||
    message.deletedAt ||
    message.senderType !== 'agent' ||
    actor.principalType !== 'service' ||
    !actor.principalId ||
    message.principalId !== actor.principalId
  )
    throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  return applyEdit(message, null, rawContent, contentJson, actor, actor.principalId)
}

/**
 * Load a live message the actor may change in place: its parent is visible to
 * them and the edit rule (the author, for the kind of message it is) allows
 * it. Blocked-sender notices and assistant messages are never editable.
 * Shared by body edits and by adding or removing a sent message's files.
 */
export async function loadEditableMessage(
  messageId: ConversationMessageId,
  actor: Actor
): Promise<{ message: ConversationMessage; parent: MessageParent; viewerId: PrincipalId }> {
  const [message] = await db
    .select()
    .from(conversationMessages)
    .where(eq(conversationMessages.id, messageId))
    .limit(1)
  if (!message || message.deletedAt || (!message.conversationId && !message.ticketId)) {
    throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  }
  // A parent the actor cannot see hides its messages too, before any other
  // refusal could tell the message exists.
  const parent = await assertMessageParentVisible(message, actor)

  if (message.metadata?.block) {
    throw new ForbiddenError('FORBIDDEN', 'This message cannot be edited')
  }
  const assistantId = await assistantPrincipalIdOnce()
  if (assistantId && message.principalId === assistantId) {
    throw new ForbiddenError('FORBIDDEN', 'Assistant messages cannot be edited')
  }

  const viewerId = actor.principalId
  if (!viewerId) throw new ForbiddenError('FORBIDDEN', 'A session is required to edit a message')

  const decision = canEditMessage(actor, {
    senderType: message.senderType,
    authorPrincipalId: message.principalId,
    parent: permissionParentOf(parent),
    isInternal: message.isInternal,
  })
  if (!decision.allowed) throw new ForbiddenError('FORBIDDEN', decision.reason)
  // An in-flight thread-channel post already captured the original body.
  // Wait until that send settles so the two copies don't diverge.
  if (message.metadata?.channelDelivery?.status === 'pending') {
    throw new ValidationError('VALIDATION_ERROR', 'This message is still sending')
  }
  return { message, parent, viewerId }
}

async function applyEdit(
  message: ConversationMessage,
  parent: MessageParent | null,
  rawContent: string,
  contentJson: TiptapContent | null,
  actor: Actor,
  viewerId: PrincipalId
): Promise<AgentConversationMessageDTO> {
  const safeContentJson = contentJson ? sanitizeTiptapContent(contentJson) : null
  const fallbackLabel = richMessageFallbackLabel(safeContentJson)
  const hasAttachments = (message.attachments?.length ?? 0) > 0
  const content = validateContent(
    resolveMessageContent(rawContent, safeContentJson),
    hasAttachments || !!fallbackLabel
  )

  if (bodyUnchanged(message, content, safeContentJson)) {
    return toAgentDto(message, viewerId)
  }

  const githubCommentId =
    message.conversationId && !message.isInternal ? message.metadata?.githubCommentId : undefined
  if (githubCommentId && message.conversationId) {
    if (!parent) throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
    const { updateGitHubIssueComment } =
      await import('@/lib/server/domains/channels/github-deliver')
    const { contentJsonToMarkdown } = await import('@/lib/server/markdown-tiptap')
    await db.transaction((tx) => lockGitHubMessageForChange(tx, message, parent, actor, 'edit'))
    await updateGitHubIssueComment(
      message.conversationId,
      githubCommentId,
      contentJsonToMarkdown(safeContentJson, content)
    )
  }

  const now = new Date()
  const metadata = withoutTranslatedFrom(message.metadata ?? null)
  const updated = await db.transaction(async (tx) => {
    // Deleting a message locks the conversation, then the message. Take them
    // in the same order here, or the two can deadlock.
    if (message.conversationId) await lockConversationForPreview(tx, message.conversationId)
    const [row] = await tx
      .update(conversationMessages)
      .set({
        content,
        contentJson: safeContentJson,
        metadata,
        editedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(conversationMessages.id, message.id),
          isNull(conversationMessages.deletedAt),
          // Removal may have reassigned the message while the edit waited.
          // An edit that GitHub already shows is kept.
          !githubCommentId && message.principalId
            ? eq(conversationMessages.principalId, message.principalId)
            : undefined
        )
      )
      .returning()
    if (!row) return null

    if (row.isInternal && (row.conversationId || row.ticketId)) {
      const mentionedIds = extractMentions(safeContentJson)
      await tx
        .delete(conversationMessageMentions)
        .where(
          and(
            eq(conversationMessageMentions.conversationMessageId, row.id),
            mentionedIds.size > 0
              ? notInArray(conversationMessageMentions.principalId, [...mentionedIds])
              : undefined
          )
        )
    }

    if (!row.isInternal && row.conversationId) {
      // The preview tracks the newest customer-visible message. System lines
      // never write it, so they must not stop an edit from refreshing it.
      const latest = await newestCustomerVisibleMessage(tx, row.conversationId)
      if (latest?.id === row.id) {
        await tx
          .update(conversations)
          .set({
            lastMessagePreview: preview(content || fallbackLabel, row.attachments ?? []),
            updatedAt: now,
          })
          .where(eq(conversations.id, row.conversationId))
      }
    }
    return row
  })
  if (!updated) throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')

  const noteThread = updated.conversationId
    ? { conversationId: updated.conversationId }
    : updated.ticketId
      ? { ticketId: updated.ticketId }
      : null
  if (updated.isInternal && noteThread && updated.principalId) {
    const author = (await loadAuthors([updated.principalId])).get(updated.principalId)
    await syncConversationMessageMentions({
      ...noteThread,
      conversationMessageId: updated.id,
      mentionedIds: extractMentions(safeContentJson),
      authorPrincipalId: updated.principalId,
      authorName: author?.displayName ?? 'A teammate',
      content,
      contentJson: safeContentJson,
      // An edit alerts only mentions the previous text did not already make.
      alreadyMentionedIds: extractMentions(message.contentJson),
    })
  }

  const { dto, ticketEdit } = await publishMessageChange(updated, actor, viewerId)
  // A public reply shown in a ticket thread also tells the ticket's
  // integrations (ticket.reply_updated); an internal note never does.
  if (ticketEdit && !updated.isInternal && updated.senderType !== 'system') {
    const { emitTicketReplyUpdated } = await import('@/lib/server/domains/tickets/ticket.webhooks')
    void emitTicketReplyUpdated(
      actor,
      ticketEdit.ticketId,
      ticketEdit.message,
      updated.editedAt ?? now
    )
  }
  return dto
}

/**
 * Fan an in-place change to a sent message (its body or its files) out to
 * every surface showing it: open ticket threads, the inbox, the visitor's
 * copy of a public message, and the conversation's message.updated webhook.
 * Returns the agent DTO and, when the message renders in a ticket thread,
 * that ticket and the message as pushed there.
 */
export async function publishMessageChange(
  updated: ConversationMessage,
  actor: Actor,
  viewerId: PrincipalId
): Promise<{
  dto: AgentConversationMessageDTO
  ticketEdit: { ticketId: TicketId; message: ConversationMessageDTO } | null
}> {
  const dto = await toAgentDto(updated, viewerId)
  const ticketEdit = await publishTicketThreadEdit(updated)

  if (updated.conversationId) {
    publishAgentConversationEvent({
      kind: 'message_updated',
      conversationId: updated.conversationId,
      message: dto,
    })
    if (!updated.isInternal) {
      // The visitor's channel: the name the customer's thread shows.
      const author = updated.principalId
        ? ((await loadAuthors([updated.principalId], { forCustomer: true })).get(
            updated.principalId
          ) ?? fallbackAuthor(updated.principalId))
        : null
      publishConversationOnlyEvent(updated.conversationId, {
        kind: 'message_edited',
        conversationId: updated.conversationId,
        message: toMessageDTO(updated, author),
      })
      const [current] = await db
        .select()
        .from(conversations)
        .where(eq(conversations.id, updated.conversationId))
        .limit(1)
      if (current) {
        publishConversationUpdate(current.id, await conversationToDTO(current, 'agent'))
        void emitMessageUpdated(
          actor,
          {
            principalId: viewerId,
            displayName: author?.displayName ?? null,
            avatarUrl: author?.avatarUrl ?? null,
          },
          updated,
          current
        )
      }
    }
  }

  return { dto, ticketEdit }
}
