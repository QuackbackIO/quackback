import type { z } from 'zod'
import type { ConversationAttributeId, ConversationId, TicketId } from '@quackback/ids'
import { assertConversationVisible } from '../conversation/conversation-visibility'
import { loadPairAttributes, ticketAttributeValues } from '../tickets/pair-attributes'
import { getTicketType } from '../tickets/ticket-type.service'
import { setTicketFieldValue } from '../tickets/ticket-field.service'
import { assertTicketVisible } from '../tickets/ticket.service'
import * as attributes from '../conversation-attributes/conversation-attribute.service'
import { setConversationAttribute } from '../conversation-attributes/set-attribute.service'
import { attributeValueCounts } from '../conversation-attributes/attribute-value-counts.service'
import type { ApiAuthContext } from './auth'
import { serviceActorFromApiAuth } from './service-actor'
import { parseTypeId } from './validation'
import { validatedQuery } from './query'
import {
  attributeList,
  countAttributes,
  type patchAttribute,
  type setSupportValue,
  type setTicketValueSchema,
} from './support-attributes-contract'

export { createConversationAttribute } from '../conversation-attributes/conversation-attribute.service'
export { previewAttribute } from '../conversation-attributes/attribute-preview-input'
export { draftAttributeDescriptions } from '../conversation-attributes/attribute-description-draft.service'

function attributeId(id: string) {
  return parseTypeId<ConversationAttributeId>(id, 'conv_attr', 'attribute ID')
}
export function definitions(url: URL) {
  const filters = validatedQuery(url, attributeList)
  return attributes.listConversationAttributes({
    includeArchived: filters.includeArchived === 'true',
  })
}
export function counts(auth: ApiAuthContext, url: URL) {
  return attributeValueCounts(validatedQuery(url, countAttributes), serviceActorFromApiAuth(auth))
}
export function updateDefinition(id: string, input: z.infer<typeof patchAttribute>) {
  return attributes.updateConversationAttribute(attributeId(id), input)
}
export function archiveDefinition(id: string) {
  return attributes.archiveConversationAttribute(attributeId(id))
}
export function restoreDefinition(id: string) {
  return attributes.restoreConversationAttribute(attributeId(id))
}

type ValueInput = z.infer<typeof setSupportValue>
async function values(
  auth: ApiAuthContext,
  target: { conversationId: ConversationId } | { ticketId: TicketId },
  input?: ValueInput
) {
  const actor = serviceActorFromApiAuth(auth)
  const row =
    'conversationId' in target
      ? await assertConversationVisible(target.conversationId, actor)
      : await assertTicketVisible(target.ticketId, actor)
  if (!input && 'type' in row) {
    const [pairs, type] = await Promise.all([
      loadPairAttributes([row]),
      row.ticketTypeId ? getTicketType(row.ticketTypeId) : undefined,
    ])
    return {
      id: row.id,
      ...ticketAttributeValues(row.customAttributes, pairs.get(row.id), type?.fields),
    }
  }
  const customAttributes = input
    ? await setConversationAttribute(target, input.key, input.value, 'teammate', actor)
    : row.customAttributes
  return { id: row.id, customAttributes }
}
export function conversationValues(auth: ApiAuthContext, id: string, input?: ValueInput) {
  return values(auth, { conversationId: parseTypeId<ConversationId>(id, 'conversation') }, input)
}
export function ticketValues(auth: ApiAuthContext, id: string, input?: ValueInput) {
  return values(auth, { ticketId: parseTypeId<TicketId>(id, 'ticket') }, input)
}
export const setConversationValue = conversationValues
export async function setTicketValue(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof setTicketValueSchema>
) {
  if (input.kind !== 'field') return ticketValues(auth, id, input)
  const ticketId = parseTypeId<TicketId>(id, 'ticket')
  const { customAttributes, fieldValues } = await setTicketFieldValue(
    ticketId,
    input.key,
    input.value,
    serviceActorFromApiAuth(auth)
  )
  return { id: ticketId, customAttributes, fieldValues }
}
