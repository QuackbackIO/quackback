import type { ConversationAttributeOption, Ticket, Transaction } from '@/lib/server/db'
import { ticketUpdated } from '@/lib/server/events/catalogue'
import { emit } from '@/lib/server/events/emit'
import type { EventContext } from '@/lib/server/events/envelope'
import { writtenDay } from '@/lib/shared/conversation/date-rules'
import type { TicketUpdatedPayload } from '@/lib/shared/schemas/ticket-updated'

type Change = TicketUpdatedPayload['changes'][string]
type Field = Omit<Change, 'from' | 'to'> & { options?: ConversationAttributeOption[] | null }

function snapshot(field: Field, value: unknown): Change['to'] {
  if (value == null || value === '') return null
  if (field.type === 'date') return writtenDay(value)
  const option = (id: string) =>
    field.source === 'ticket_type'
      ? { name: id }
      : { id, name: field.options?.find((o) => o.id === id)?.label ?? id }
  if (field.type === 'select' && typeof value === 'string') return option(value)
  if (field.type === 'multi_select' && Array.isArray(value)) {
    const ids = value.filter((id): id is string => typeof id === 'string')
    return ids.length ? ids.map(option) : null
  }
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? value
    : null
}

export async function emitTicketFieldChange(
  tx: Transaction,
  ticket: Pick<Ticket, 'id' | 'number' | 'type' | 'ticketTypeId'>,
  field: Field,
  previous: unknown,
  current: unknown,
  changedBy: TicketUpdatedPayload['changedBy'],
  occurredAt: Date,
  cause?: Partial<EventContext>
) {
  if (previous === current) return
  // Multi-select order and provenance changes do not change the answer.
  if (Array.isArray(previous) && Array.isArray(current)) {
    const selected = new Set(previous)
    if (selected.size === current.length && current.every((id) => selected.has(id))) return
  }
  const from = snapshot(field, previous)
  const to = snapshot(field, current)
  if (from === to) return

  const { id, number, type, ticketTypeId } = ticket
  const { source, key, label } = field
  const payload: TicketUpdatedPayload = {
    ticket: { id, number, type, ticketTypeId },
    changedBy,
    changes: { [`${source}.${key}`]: { source, key, label, type: field.type, from, to } },
  }
  const service = changedBy.source !== 'teammate' && changedBy.source !== 'customer'
  await emit(tx, ticketUpdated, {
    entityId: id,
    occurredAt,
    actor: { type: service ? 'service' : 'user', id: changedBy.principalId ?? undefined },
    payload,
    context: { ...cause, source: changedBy.source },
  })
}
