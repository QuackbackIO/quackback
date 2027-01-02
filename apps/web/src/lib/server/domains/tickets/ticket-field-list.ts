import { readAttributeValue } from '@/lib/shared/conversation/attribute-values'
import { liveTicketFields, ticketDefinition } from '@/lib/shared/tickets'
import { listConversationAttributes } from '../conversation-attributes/conversation-attribute.service'
import { getTicketType } from './ticket-type.service'
import type { TicketDTO } from './ticket.types'

/** What a ticket's fields are, what each accepts and what it holds now: the
 *  live fields of its type, then the live workspace attributes. For the team. */
export async function listTicketFields(
  ticket: Pick<TicketDTO, 'ticketType' | 'fieldValues' | 'customAttributes' | 'legacyAttributeKeys'>
) {
  const [type, attributes] = await Promise.all([
    ticket.ticketType ? getTicketType(ticket.ticketType.id) : undefined,
    listConversationAttributes(),
  ])
  const fields = liveTicketFields(type?.fields ?? []).sort((a, b) => a.order - b.order)
  return [
    ...fields.map((field) => {
      const { options } = ticketDefinition(field)
      return {
        kind: 'field' as const,
        key: field.key,
        label: field.label,
        type: field.type,
        ...(options ? { options } : {}),
        required: field.required,
        value: ticket.fieldValues?.[field.key] ?? null,
      }
    }),
    ...attributes.map(({ key, label, fieldType, options }) => {
      const stored = readAttributeValue(ticket.customAttributes[key])
      // A bare value under this key can be a form answer, as in the panel.
      const own = stored?.src || ticket.legacyAttributeKeys?.includes(key) ? stored : null
      return {
        kind: 'attribute' as const,
        key,
        label,
        type: fieldType,
        ...(options ? { options: options.map(({ id, label }) => ({ id, label })) } : {}),
        value: own?.v ?? null,
        ...(own?.src ? { source: own.src } : {}),
      }
    }),
  ]
}
