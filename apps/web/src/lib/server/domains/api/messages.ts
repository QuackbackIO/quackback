import type { z } from 'zod'
import type { ConversationMessageId } from '@quackback/ids'
import { db, conversationMessages, and, eq, isNull } from '@/lib/server/db'
import { NotFoundError } from '@/lib/shared/errors'
import { assistantPrincipalIdOnce } from '@/lib/server/messages/assistant-principal'
import { customerVisibleMessageSql } from '@/lib/server/messages/customer-audience'
import { assertMessageParentVisible } from '../conversation/message-parent'
import {
  loadAuthors,
  fallbackAuthor,
  toMessageDTO,
  enrichMessageForAgent,
  listFlaggedMessages,
} from '../conversation/conversation.query'
import { editConversationMessage } from '../conversation/conversation.edit'
import { deleteConversationMessage } from '../conversation/conversation.service'
import {
  setMessageFlag,
  addMessageReaction,
  removeMessageReaction,
} from '../conversation/message.actions'
import { self } from './account'
import { type ApiAuthContext, apiScopeHeld } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import { validatedQuery } from './query'
import { type messageEdit, type messageReaction, messageQuery } from './messages-contract'

const messageId = (id: string) =>
  parseTypeId<ConversationMessageId>(id, 'conversation_msg', 'message ID')

// Reactions and Saved for later belong to a person. Keep edit and delete
// attribution on the key's own service principal.
function personal(auth: ApiAuthContext) {
  return { ...serviceActorFromApiAuth(auth), principalId: self(auth) }
}
export async function message(auth: ApiAuthContext, id: string, url: URL) {
  const includeInternal = validatedQuery(url, messageQuery).includeInternal === 'true'
  const [row] = await db
    .select()
    .from(conversationMessages)
    .where(
      and(
        eq(conversationMessages.id, messageId(id)),
        isNull(conversationMessages.deletedAt),
        includeInternal ? undefined : customerVisibleMessageSql()
      )
    )
    .limit(1)
  if (!row) throw new NotFoundError('MESSAGE_NOT_FOUND', 'Message not found')
  const parent = await assertMessageParentVisible(row, serviceActorFromApiAuth(auth))
  const author = row.principalId
    ? ((await loadAuthors([row.principalId], { preferAccountName: true })).get(row.principalId) ??
      fallbackAuthor(row.principalId))
    : null
  const account = apiScopeHeld(auth, 'read:account') ? self(auth) : null
  const dto = await enrichMessageForAgent(
    toMessageDTO(row, author, await assistantPrincipalIdOnce()),
    account ?? auth.principalId
  )
  return {
    id: dto.id,
    conversationId: parent.kind === 'conversation' && !parent.via ? parent.conversationId : null,
    ticketId: parent.kind === 'ticket' ? parent.ticketId : null,
    authorName: dto.author?.displayName ?? null,
    authorPrincipalId: dto.author?.principalId ?? null,
    content: dto.content,
    attachments: dto.attachments,
    senderType: dto.senderType,
    isAssistant: dto.isAssistant,
    isInternal: dto.isInternal,
    editedAt: dto.editedAt ?? null,
    createdAt: dto.createdAt,
    flaggedAt: account ? dto.flaggedAt : null,
    reactions: dto.reactions.map(({ emoji, count, hasReacted }) => ({
      emoji,
      count,
      hasReacted: account ? hasReacted : null,
    })),
  }
}
export async function edit(auth: ApiAuthContext, id: string, input: z.infer<typeof messageEdit>) {
  const dto = await editConversationMessage(
    messageId(id),
    input.content,
    null,
    serviceActorFromApiAuth(auth)
  )
  return { id: dto.id, editedAt: dto.editedAt ?? null, isInternal: dto.isInternal }
}
export async function remove(auth: ApiAuthContext, id: string) {
  await deleteConversationMessage(messageId(id), serviceActorFromApiAuth(auth))
  return { id, deleted: true }
}
export function saved(auth: ApiAuthContext) {
  return listFlaggedMessages(personal(auth))
}
export function save(auth: ApiAuthContext, id: string) {
  return setMessageFlag(messageId(id), true, personal(auth))
}
export function unsave(auth: ApiAuthContext, id: string) {
  return setMessageFlag(messageId(id), false, personal(auth))
}
export async function react(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof messageReaction>
) {
  const { reactions } = await addMessageReaction(messageId(id), input.emoji, personal(auth))
  return {
    reactions: reactions.map(({ emoji, count, hasReacted }) => ({ emoji, count, hasReacted })),
  }
}
export async function unreact(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof messageReaction>
) {
  const { reactions } = await removeMessageReaction(messageId(id), input.emoji, personal(auth))
  return {
    reactions: reactions.map(({ emoji, count, hasReacted }) => ({ emoji, count, hasReacted })),
  }
}
