import type { TicketId, TicketTypeId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  sql,
  ticketActivity,
  tickets,
  ticketTypes,
  type Transaction,
  type Ticket,
} from '@/lib/server/db'
import { can } from '@/lib/server/policy/authorize'
import { ticketFilter } from '@/lib/server/policy/tickets'
import type { EventContext } from '@/lib/server/events/envelope'
import type { TicketDTO } from './ticket.types'
import type { Actor } from '@/lib/server/policy/types'
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { isPlainRecord } from '@/lib/shared/record'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  liveTicketFields,
  ticketOptionName,
  validateTicketIntakeValues,
} from '@/lib/shared/tickets'
import { setTicketAttribute } from '../conversation-attributes/set-attribute.service'
import { ticketRowToDTO } from './ticket.dto'
import { publishTicketUpdated } from './ticket-intake.service'

interface WorkflowWrite {
  tx: Transaction
  workflowId: string
  cause?: Partial<EventContext>
}

export function setTicketFieldValue(
  id: TicketId,
  key: string,
  value: unknown,
  actor: Actor
): Promise<TicketDTO>
// A workflow owns the transaction and publishes to inboxes after its checkpoint commits.
export function setTicketFieldValue(
  id: TicketId,
  key: string,
  value: unknown,
  actor: Actor,
  workflow: WorkflowWrite
): Promise<Ticket | null>
export async function setTicketFieldValue(
  id: TicketId,
  key: string,
  value: unknown,
  actor: Actor,
  workflow?: WorkflowWrite
) {
  if (!can(actor, PERMISSIONS.TICKET_SET_STATUS)) {
    throw new ForbiddenError('FORBIDDEN', 'You cannot edit ticket fields')
  }

  const save = async (tx: Transaction) => {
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
    if (field.archivedAt) {
      throw new ValidationError('ATTRIBUTE_ARCHIVED', `Ticket field '${key}' is archived`)
    }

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
      ...(field.type === 'date' || field.type === 'date_time' ? { createdAt: row.updatedAt } : {}),
      metadata: {
        key,
        label: field.label,
        from,
        to,
        ...(workflow ? { workflowId: workflow.workflowId } : {}),
      },
    })
    const { emitTicketFieldChange } = await import('./ticket-field-event')
    await emitTicketFieldChange(
      tx,
      row,
      { source: 'ticket_type', key, label: field.label, type: field.type },
      from,
      to,
      {
        source: workflow ? 'workflow' : actor.principalType === 'service' ? 'api' : 'teammate',
        ...(workflow ? { workflowId: workflow.workflowId } : {}),
        principalId: actor.principalId,
      },
      row.updatedAt,
      workflow?.cause
    )
    return { row, changed: true }
  }

  if (workflow) {
    const result = await save(workflow.tx)
    return result.changed ? result.row : null
  }
  const result = await db.transaction(save)
  return result.changed ? publishTicketUpdated(result.row) : ticketRowToDTO(result.row)
}

/**
 * Set a ticket's own field (kind 'field') or a workspace attribute as a
 * teammate. A ticket that already holds the value is left alone.
 */
export async function setTicketField(
  id: TicketId,
  { kind, key, value }: { kind?: 'field'; key: string; value: unknown },
  actor: Actor
): Promise<void> {
  if (kind === 'field') {
    await setTicketFieldValue(id, key, value, actor)
    return
  }
  if (!can(actor, PERMISSIONS.TICKET_SET_STATUS)) {
    throw new ForbiddenError('FORBIDDEN', 'You cannot edit ticket attributes')
  }
  await setTicketAttribute(id, key, value, actor)
}

/** Check a new ticket's answers in its create transaction, before any write. */
export async function newTicketFieldValues(
  tx: Transaction,
  ticketTypeId: TicketTypeId | null,
  values: Record<string, unknown>
): Promise<Record<string, unknown>> {
  if (!ticketTypeId) {
    throw new ValidationError('VALIDATION_ERROR', 'fieldValues needs a ticketTypeId')
  }
  const [type] = await tx
    .select({ fields: ticketTypes.fields })
    .from(ticketTypes)
    .where(eq(ticketTypes.id, ticketTypeId))
    .for('share')
  const fields = type?.fields ?? []
  for (const key of Object.keys(values)) {
    const field = fields.find((f) => f.key === key)
    if (!field) throw new ValidationError('VALIDATION_ERROR', `Unknown ticket field '${key}'`)
    if (field.archivedAt) {
      throw new ValidationError('VALIDATION_ERROR', `Ticket field '${key}' is archived`)
    }
  }
  const result = validateTicketIntakeValues(liveTicketFields(fields), values, {
    includeInternal: true,
    edit: true,
  })
  if (!result.ok) {
    throw new ValidationError('VALIDATION_ERROR', result.errors.map((e) => e.message).join('; '))
  }
  return result.values
}
