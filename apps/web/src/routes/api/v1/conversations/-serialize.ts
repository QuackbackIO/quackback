import type { ConversationDTO, ConversationMessageDTO } from '@/lib/shared/conversation/types'
import { realEmail } from '@/lib/shared/anonymous-email'

/** Public, stable conversation shape for the read API. */
export function serializeConversation(dto: ConversationDTO) {
  return {
    id: dto.id,
    status: dto.status,
    channel: dto.channel,
    priority: dto.priority,
    subject: dto.subject,
    visitorPrincipalId: dto.visitor.principalId,
    visitorEmail: realEmail(dto.visitorEmail),
    assignedAgentPrincipalId: dto.assignedAgent?.principalId ?? null,
    lastMessageAt: dto.lastMessageAt,
    resolvedAt: dto.resolvedAt,
    createdAt: dto.createdAt,
  }
}

/** Public, stable message shape for the read API. `attachments` are the DTO's
 *  client form (`attachmentForClient`): each `url` carries a current read
 *  capability, as on the ticket read API (`serializeTicketMessage`). Without
 *  them an attachment-only message reads as an empty `content`. */
export function serializeMessage(dto: ConversationMessageDTO) {
  return {
    id: dto.id,
    conversationId: dto.conversationId,
    senderType: dto.senderType,
    isInternal: dto.isInternal,
    authorPrincipalId: dto.author?.principalId ?? null,
    authorName: dto.author?.displayName ?? null,
    content: dto.content,
    attachments: dto.attachments?.length ? dto.attachments : null,
    createdAt: dto.createdAt,
    editedAt: dto.editedAt ?? null,
  }
}
