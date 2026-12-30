/** Public message actions accept conversation and ticket parents. Private
 * Copilot transcripts stay outside this boundary. */
import {
  and,
  conversationMessages,
  eq,
  type Conversation,
  type ConversationMessage,
  type Transaction,
} from '@/lib/server/db'
import type { ConversationId, TicketId } from '@quackback/ids'
import { NotFoundError, isNotFoundError } from '@/lib/shared/errors'
import type { Actor } from '@/lib/server/policy/types'
import { canDeleteMessage, canEditMessage } from '@/lib/server/policy/conversation'
import { assertConversationVisible, loadConversationOr404 } from './conversation-visibility'
import { lockConversationForPreview } from './conversation.preview'

export type MessageParent =
  | { kind: 'ticket'; ticketId: TicketId }
  | {
      kind: 'conversation'
      conversationId: ConversationId
      conversation: Conversation
      /** Set when the message was admitted as the pair of a visible customer
       *  ticket: the actor acts on it through the ticket, with ticket keys. */
      via?: 'pair'
    }

/** Which thread's permissions apply to a message: a pair-admitted message is
 *  acted on through its ticket. */
export function permissionParentOf(parent: MessageParent): 'conversation' | 'ticket' {
  return parent.kind === 'ticket' || parent.via === 'pair' ? 'ticket' : 'conversation'
}

// Check in a short transaction before calling GitHub: the author can change
// while we wait for a removal or merge to release the chat. An edit that GitHub
// accepted is then always stored. A delete is checked again, and one refused
// that late is stored when GitHub reports the deleted comment.
export async function lockGitHubMessageForChange(
  tx: Transaction,
  message: ConversationMessage,
  parent: MessageParent,
  actor: Actor,
  action: 'edit' | 'delete'
) {
  if (parent.kind !== 'conversation')
    throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  const locked = await lockConversationForPreview(tx, parent.conversationId)
  const [current] = await tx
    .select({
      principalId: conversationMessages.principalId,
      deletedAt: conversationMessages.deletedAt,
    })
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, message.id),
        eq(conversationMessages.conversationId, parent.conversationId)
      )
    )
    .limit(1)
  // A personal key acts for its creator.
  const actingFor = actor.scopePrincipalId ?? actor.principalId
  if (!locked || !current) throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  // A different moderator can still delete a reassigned message. The
  // removed author cannot use their old moderator permissions to do so.
  if (
    current.principalId !== message.principalId &&
    (action === 'edit' || actingFor === message.principalId)
  ) {
    throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  }
  const authored = {
    senderType: message.senderType,
    authorPrincipalId: current.principalId,
    parent: permissionParentOf(parent),
    isInternal: message.isInternal,
  }
  const allowed =
    action === 'edit'
      ? !current.deletedAt && canEditMessage(actor, authored).allowed
      : canDeleteMessage(actor, authored, locked).allowed
  if (!allowed) throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  return locked
}

/**
 * Resolve `message`'s parent and check that the actor can see it: the ticket
 * through `assertTicketVisible`, the conversation through
 * `assertConversationVisible`. A conversation the actor cannot see is still
 * admitted when it is the pair of a customer ticket they can see: the ticket
 * thread shows that conversation's messages, and its actions must work there
 * too. A parent the actor cannot see throws NotFound (never Forbidden), so a
 * teammate outside its scope can't tell it exists.
 */
export async function resolveMessageParent(
  message: ConversationMessage,
  actor: Actor,
  tx?: Transaction
): Promise<MessageParent> {
  if (message.workspaceThreadKey) throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  if (message.ticketId) {
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(message.ticketId, actor)
    return { kind: 'ticket', ticketId: message.ticketId }
  }
  // A message has exactly one parent, so conversationId is guaranteed here.
  const conversationId = message.conversationId as ConversationId
  try {
    const conversation = await assertConversationVisible(conversationId, actor, tx)
    return { kind: 'conversation', conversationId, conversation }
  } catch (err) {
    if (!isNotFoundError(err)) throw err
    const { resolvePairTicketIdForConversation } =
      await import('@/lib/server/domains/tickets/pair-thread.service')
    const pairTicketId = await resolvePairTicketIdForConversation(conversationId, tx)
    if (!pairTicketId) throw err
    const { assertTicketVisible } = await import('@/lib/server/domains/tickets/ticket.service')
    await assertTicketVisible(pairTicketId, actor, tx)
    return {
      kind: 'conversation',
      conversationId,
      conversation: await loadConversationOr404(conversationId, tx),
      via: 'pair',
    }
  }
}

/**
 * `resolveMessageParent` for a path that names the message, not its parent:
 * a parent the actor cannot see answers as a missing message.
 */
export async function assertMessageParentVisible(
  message: ConversationMessage,
  actor: Actor,
  tx?: Transaction
): Promise<MessageParent> {
  try {
    return await resolveMessageParent(message, actor, tx)
  } catch (err) {
    if (isNotFoundError(err)) throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
    throw err
  }
}
