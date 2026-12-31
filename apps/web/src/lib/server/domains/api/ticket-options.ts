import type { z } from 'zod'
import type { TicketStatusId, TicketTypeId } from '@quackback/ids'
import type { TicketStatusEntity } from '@/lib/server/db'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { parseTypeId } from './validation'
import type {
  createTicketTypeSchema,
  editTicketType,
  createTicketStatusSchema,
  editTicketStatus,
  statusOrder,
} from './ticket-options-contract'
import * as types from '@/lib/server/domains/tickets/ticket-type.service'
import * as statuses from '@/lib/server/domains/tickets/ticket-status.service'
export { getStageLabels, setStageLabels } from '@/lib/server/domains/settings/settings.tickets'

const typeId = (raw: string) => parseTypeId<TicketTypeId>(raw, 'ticket_type', 'ticket type ID')
const statusId = (raw: string) =>
  parseTypeId<TicketStatusId>(raw, 'ticket_status', 'ticket status ID')
export async function listTypes() {
  return (await types.listTicketTypes({})).map((t) => types.ticketTypeToDTO(t))
}
export async function usage() {
  const [rows, counts] = await Promise.all([
    types.listTicketTypes({ includeArchived: true }),
    types.ticketTypeUsageMap(),
  ])
  return rows.map((row) => types.ticketTypeToDTO(row, counts.get(row.id as TicketTypeId) ?? 0))
}
export async function getType(id: string) {
  const row = await types.getTicketType(typeId(id))
  if (row.deletedAt) throw new NotFoundError('TICKET_TYPE_NOT_FOUND', 'Ticket type not found')
  return types.ticketTypeToDTO(row)
}
export async function createType(input: z.infer<typeof createTicketTypeSchema>) {
  return types.ticketTypeToDTO(await types.createTicketType(input))
}
export async function updateType(id: string, input: z.infer<typeof editTicketType>) {
  return types.ticketTypeToDTO(await types.updateTicketType(typeId(id), input))
}
export async function archiveType(id: string) {
  return types.ticketTypeToDTO(await types.archiveTicketType(typeId(id)))
}
export async function restoreType(id: string) {
  return types.ticketTypeToDTO(await types.restoreTicketType(typeId(id)))
}

function status(row: TicketStatusEntity) {
  const { id, name, slug, color, category, publicStage: stage, position, isDefault } = row
  return { id, name, slug, color, category, stage, position, isDefault }
}
export async function listStatuses() {
  return (await statuses.listTicketStatuses()).map(status)
}
export async function createStatus(input: z.infer<typeof createTicketStatusSchema>) {
  return status(await statuses.createTicketStatus(input))
}
export async function updateStatus(id: string, input: z.infer<typeof editTicketStatus>) {
  return status(await statuses.updateTicketStatusEntity(statusId(id), input))
}
export async function removeStatus(id: string) {
  await statuses.softDeleteTicketStatus(statusId(id))
  return { id, deleted: true }
}
export async function reorder(input: z.infer<typeof statusOrder>) {
  const visible = new Set((await statuses.listTicketStatuses()).map((s) => s.id))
  const ids = input.orderedIds as TicketStatusId[]
  if (ids.length !== visible.size || !ids.every((id) => visible.has(id)))
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Provide every active ticket status ID exactly once'
    )
  await statuses.reorderTicketStatuses(ids)
  return input
}
