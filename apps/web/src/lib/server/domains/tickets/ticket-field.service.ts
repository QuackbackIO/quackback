import type { TicketId } from '@quackback/ids'
import { and, db, eq, sql, ticketActivity, tickets, ticketTypes } from '@/lib/server/db'
import { can } from '@/lib/server/policy/authorize'
import { ticketFilter } from '@/lib/server/policy/tickets'
import type { Actor } from '@/lib/server/policy/types'
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { isPlainRecord } from '@/lib/shared/record'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ticketOptionName, validateTicketIntakeValues } from '@/lib/shared/tickets'
import { ticketRowToDTO } from './ticket.dto'
import { publishTicketUpdated } from './ticket-intake.service'

export async function setTicketFieldValue(id: TicketId, key: string, value: unknown, actor: Actor) {
  if (!can(actor, PERMISSIONS.TICKET_SET_STATUS)) {
    throw new ForbiddenError('FORBIDDEN', 'You cannot edit ticket fields')
  }

  const result = await db.transaction(async (tx) => {
    const visible = and(eq(tickets.id, id), ticketFilter(actor))
    const [ticket] = await tx.select().from(tickets).where(visible).for('no key update')
    if (!ticket) throw new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
    if (!ticket.ticketTypeId) throw new ValidationError('VALIDATION_ERROR', 'Ticket has no type')

    const [type] = await tx
      .select({ fields: ticketTypes.fields, deletedAt: ticketTypes.deletedAt })
      .from(ticketTypes)
      .where(eq(ticketTypes.id, ticket.ticketTypeId))
      .for('share')
    if (!type || type.deletedAt) {
      throw new ValidationError('VALIDATION_ERROR', 'Ticket type is archived or unavailable')
    }
    const field = type.fields.find((f) => f.key === key)
    if (!field) throw new ValidationError('VALIDATION_ERROR', 'Unknown ticket field')

    const answer = validateTicketIntakeValues(
      [field],
      { [key]: value },
      { includeInternal: true, edit: true }
    )
    if (!answer.ok) throw new ValidationError('VALIDATION_ERROR', answer.errors[0]!.message)

    // A pair's workspace value lives on the conversation. Never replace an
    // envelope or another kind of data left in the ticket's own slot.
    const stored = ticket.customAttributes
    if (!isPlainRecord(stored)) {
      throw new ValidationError('VALIDATION_ERROR', 'Invalid stored ticket fields')
    }
    const raw = Object.hasOwn(stored, key) ? stored[key] : null
    const from = typeof raw === 'string' ? ticketOptionName(field, raw) : raw
    const expected =
      field.type === 'checkbox' ? 'boolean' : field.type === 'number' ? 'number' : 'string'
    if (from !== null && typeof from !== expected) {
      throw new ValidationError(
        'VALIDATION_ERROR',
        `${field.label} is already in use by another value`
      )
    }
    const to = answer.values[key] ?? null
    if (raw === to) return { row: ticket, changed: false }

    const [row] = await tx
      .update(tickets)
      .set({
        customAttributes:
          to === null
            ? sql`${tickets.customAttributes} - ${key}::text`
            : sql`${tickets.customAttributes} || ${JSON.stringify(answer.values)}::jsonb`,
        updatedAt: from === to ? ticket.updatedAt : new Date(),
      })
      .where(visible)
      .returning()
    if (!row) throw new NotFoundError('TICKET_NOT_FOUND', 'Ticket not found')
    if (from === to) return { row, changed: false }
    await tx.insert(ticketActivity).values({
      ticketId: id,
      principalId: actor.principalId,
      type: 'field.changed',
      metadata: { key, label: field.label, from, to },
    })
    const { emitTicketFieldChange } = await import('./ticket-field-event')
    await emitTicketFieldChange(
      tx,
      row,
      { source: 'ticket_type', key, label: field.label, type: field.type },
      from,
      to,
      {
        source: actor.principalType === 'service' ? 'api' : 'teammate',
        principalId: actor.principalId,
      },
      row.updatedAt
    )
    return { row, changed: true }
  })

  return result.changed ? publishTicketUpdated(result.row) : ticketRowToDTO(result.row)
}
