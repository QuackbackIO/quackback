/**
 * Conversation authorization.
 *
 * Mirrors the policy module contract (see policy/types.ts): pure functions
 * returning an explicit Decision so every deny carries a machine-readable
 * reason. Conversations are owned by a single visitor principal; which
 * teammates see one is the row scope of `conversationFilter`
 * (policy/conversations.ts), checked per item by `assertConversationVisible`.
 */
import { allowDecision, denyDecision, isUnscopedService, type Actor, type Decision } from './types'
import { can, authorize } from './authorize'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { writePermissionFor } from '@/lib/shared/conversation/message-permissions'
import type { PrincipalId } from '@quackback/ids'
import type { ConversationStatus } from '@/lib/server/db'

export interface ConversationShape {
  visitorPrincipalId: PrincipalId
  status: ConversationStatus
}

/**
 * What the caller resolved about the actor's relationship to the
 * conversation beyond ownership: `participant` = a customer the paired
 * customer ticket was shared with (conversation-participant.service's
 * `hasParticipantThreadAccess`). Policy stays pure, so the caller looks it up;
 * omitted, every check behaves as before ticket sharing.
 */
export interface ConversationAccess {
  participant: boolean
}

/**
 * Whether a refused visitor send may say why instead of NotFound: the actor
 * owns the conversation, is a customer its paired ticket was shared with, or
 * is a workspace-wide service principal. This is not a visibility check: a
 * teammate sees a conversation through `assertConversationVisible`, the SQL
 * check that follows their team scope.
 */
export function mayExplainVisitorRefusal(
  actor: Actor,
  conv: ConversationShape,
  access?: ConversationAccess
): Decision {
  if (isUnscopedService(actor)) return allowDecision()
  if (actor.principalId && actor.principalId === conv.visitorPrincipalId) return allowDecision()
  if (actor.principalId && actor.principalType !== 'service' && access?.participant) {
    return allowDecision()
  }
  return denyDecision('You do not have access to this conversation')
}

/**
 * Who may post a visitor-side message. The actor must own the conversation,
 * or be a customer its paired ticket was shared with.
 * A closed conversation can still be replied to — sending reopens it. Service
 * principals (API keys/integrations) can never post as a visitor.
 */
export function canSendVisitorMessage(
  actor: Actor,
  conv: ConversationShape,
  access?: ConversationAccess
): Decision {
  if (!actor.principalId) return denyDecision('A session is required to send a message')
  if (actor.principalType === 'service')
    return denyDecision('Service principals cannot send messages')
  if (actor.principalId !== conv.visitorPrincipalId && !access?.participant)
    return denyDecision('You do not have access to this conversation')
  return allowDecision()
}

/** Who may start a new conversation: any visitor (anonymous or identified) that
 * has a resolved principal. Service principals are excluded. */
export function canStartConversation(actor: Actor): Decision {
  if (!actor.principalId) return denyDecision('A session is required to start a conversation')
  if (actor.principalType === 'service')
    return denyDecision('Service principals cannot start a conversation')
  return allowDecision()
}

/** Who may reply as a support agent or manage conversations: team members only. */
export function canActAsAgent(actor: Actor): Decision {
  if (can(actor, PERMISSIONS.CONVERSATION_REPLY)) return allowDecision()
  return denyDecision('Only team members can act as a support agent')
}

interface AuthoredMessage {
  senderType: 'visitor' | 'agent' | 'system'
  // Null for author-less rows, which are never "your own message".
  authorPrincipalId: PrincipalId | null
  parent: 'conversation' | 'ticket'
  isInternal: boolean
}

/**
 * Who may delete a message, the way Slack does it: anyone may delete their own
 * agent message while they hold the permission that writes it; a moderator
 * (`conversation.manage`) may delete anyone's; and the visitor who owns a
 * conversation, or a customer its ticket was shared with, may delete their own
 * visitor-side message in it. System rows are refused by the caller before
 * this check.
 */
export function canDeleteMessage(
  actor: Actor,
  message: AuthoredMessage,
  // The owning conversation, or null for a ticket-parented message.
  conversation: ConversationShape | null,
  access?: ConversationAccess
): Decision {
  if (message.senderType === 'system') return denyDecision('System messages cannot be deleted')
  if (can(actor, PERMISSIONS.CONVERSATION_MANAGE)) return allowDecision()
  if (message.senderType === 'agent') return ownAgentMessage(actor, message, 'delete')
  if (
    conversation &&
    actor.principalId &&
    actor.principalType !== 'service' &&
    message.authorPrincipalId === actor.principalId &&
    (conversation.visitorPrincipalId === actor.principalId || access?.participant)
  ) {
    return allowDecision()
  }
  return denyDecision('You can only delete your own messages')
}

/**
 * Who may edit a message: only the author of an agent-side message, and only
 * while they hold the permission that writes that kind of message. Unlike
 * delete there is no moderator override: nobody rewrites someone else's words.
 */
export function canEditMessage(actor: Actor, message: AuthoredMessage): Decision {
  // A teammate can also write as a customer; that row stays the customer's.
  if (message.senderType !== 'agent') return denyDecision('Only agent messages can be edited')
  return ownAgentMessage(actor, message, 'edit')
}

/** The author acting on their own agent message, with the permission that writes it. */
function ownAgentMessage(
  actor: Actor,
  message: AuthoredMessage,
  verb: 'edit' | 'delete'
): Decision {
  if (!actor.principalId) return denyDecision(`A session is required to ${verb} a message`)
  // A personal REST key may manage its own agent messages or its owner's
  // dashboard messages only with both explicit write grants. Authorization
  // still uses the capped key permissions. Attribution stays with the key.
  const personal =
    actor.principalType === 'service' &&
    actor.scopePrincipalId &&
    actor.apiKeyScopes?.includes('write:account') &&
    actor.apiKeyScopes.includes('write:chat')
  if (actor.principalType === 'service' && !personal)
    return denyDecision(`Service principals cannot ${verb} messages`)
  if (
    !message.authorPrincipalId ||
    (message.authorPrincipalId !== actor.principalId &&
      !(personal && message.authorPrincipalId === actor.scopePrincipalId))
  ) {
    return denyDecision(`You can only ${verb} your own messages`)
  }
  return authorize(actor, writePermissionFor(message))
}
