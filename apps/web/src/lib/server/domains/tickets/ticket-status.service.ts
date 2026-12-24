/**
 * Ticket status management (support platform §4.2) for the settings UI. Mirrors
 * the post-statuses service: soft-deleted statuses keep their history, and a
 * status can never be removed out from under the tickets or category that
 * depend on it.
 *
 * Delete guard choice: block-if-in-use (the safer option). A status backing any
 * live ticket cannot be deleted — the caller reassigns those tickets first —
 * rather than silently re-homing them, which would rewrite ticket history.
 */
import {
  db,
  eq,
  and,
  isNull,
  inArray,
  sql,
  asc,
  ticketStatuses,
  tickets,
  type TicketStatusEntity,
  type TicketStatusCategory,
  type TicketStage,
} from '@/lib/server/db'
import type { TicketStatusId } from '@quackback/ids'
import {
  assertHexColor,
  assertTrimmedName,
  nextPosition,
  positionCaseSql,
} from '@/lib/server/utils'
import { NotFoundError, ValidationError, ConflictError, ForbiddenError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { uniqueUnderscoreSlug } from './unique-slug'

const log = logger.child({ component: 'ticket-statuses' })

export interface CreateTicketStatusInput {
  name: string
  color: string
  category: TicketStatusCategory
  publicStage?: TicketStage | null
}

export interface UpdateTicketStatusInput {
  name?: string
  color?: string
  category?: TicketStatusCategory
  publicStage?: TicketStage | null
  position?: number
}

/** A slug unique across all statuses (including soft-deleted, since slug is globally unique). */
function uniqueSlug(name: string): Promise<string> {
  return uniqueUnderscoreSlug(name, 'status', ticketStatuses)
}

/** All non-deleted ticket statuses, ordered by category then position. */
export async function listTicketStatuses(): Promise<TicketStatusEntity[]> {
  return db.query.ticketStatuses.findMany({
    where: isNull(ticketStatuses.deletedAt),
    orderBy: [
      sql`CASE
        WHEN ${ticketStatuses.category} = 'open' THEN 0
        WHEN ${ticketStatuses.category} = 'pending' THEN 1
        WHEN ${ticketStatuses.category} = 'closed' THEN 2
      END`,
      asc(ticketStatuses.position),
    ],
  })
}

export async function createTicketStatus(
  input: CreateTicketStatusInput
): Promise<TicketStatusEntity> {
  log.debug({ name: input.name }, 'create ticket status')
  const name = assertTrimmedName(input.name, {
    required: 'Name is required',
    tooLong: 'Name must be 50 characters or less',
  })
  assertHexColor(input.color ?? '', 'Color must be in hex format (e.g., #3b82f6)')

  const slug = await uniqueSlug(name)
  // Append after the current max position so new statuses land at the end.
  const position = await nextPosition(
    ticketStatuses,
    ticketStatuses.position,
    isNull(ticketStatuses.deletedAt)
  )

  try {
    const [status] = await db
      .insert(ticketStatuses)
      .values({
        name,
        slug,
        color: input.color,
        category: input.category,
        position,
        publicStage: input.publicStage ?? null,
        isDefault: false,
      })
      .returning()
    return status
  } catch {
    // The slug unique index is the only constraint a concurrent create can trip.
    throw new ConflictError('DUPLICATE_SLUG', `A status derived from '${name}' already exists`)
  }
}

export async function updateTicketStatusEntity(
  id: TicketStatusId,
  patch: UpdateTicketStatusInput
): Promise<TicketStatusEntity> {
  log.debug({ status_id: id }, 'update ticket status')
  const existing = await db.query.ticketStatuses.findFirst({
    where: and(eq(ticketStatuses.id, id), isNull(ticketStatuses.deletedAt)),
  })
  if (!existing) throw new NotFoundError('STATUS_NOT_FOUND', `Ticket status ${id} not found`)

  const updateData: Partial<TicketStatusEntity> = {}
  if (patch.name !== undefined) {
    updateData.name = assertTrimmedName(patch.name, {
      required: 'Name cannot be empty',
      tooLong: 'Name must be 50 characters or less',
    })
  }
  if (patch.color !== undefined) {
    updateData.color = assertHexColor(patch.color, 'Color must be in hex format (e.g., #3b82f6)')
  }
  if (patch.category !== undefined) updateData.category = patch.category
  if (patch.publicStage !== undefined) updateData.publicStage = patch.publicStage
  if (patch.position !== undefined) updateData.position = patch.position

  if (Object.keys(updateData).length === 0) return existing
  const [updated] = await db
    .update(ticketStatuses)
    .set(updateData)
    .where(and(eq(ticketStatuses.id, id), isNull(ticketStatuses.deletedAt)))
    .returning()
  if (!updated) throw new NotFoundError('STATUS_NOT_FOUND', `Ticket status ${id} not found`)
  return updated
}

/** Reorder statuses by writing each id's index as its new position (single batch UPDATE). */
export async function reorderTicketStatuses(orderedIds: TicketStatusId[]): Promise<void> {
  log.debug({ count: orderedIds?.length ?? 0 }, 'reorder ticket statuses')
  if (!orderedIds || orderedIds.length === 0) {
    throw new ValidationError('VALIDATION_ERROR', 'Status IDs are required')
  }
  await db
    .update(ticketStatuses)
    .set({ position: positionCaseSql(ticketStatuses.id, orderedIds) })
    .where(inArray(ticketStatuses.id, orderedIds))
}

/**
 * Soft-delete a status. Blocked when it is the default, the last of its
 * category, or backing any live ticket (block-if-in-use — the caller reassigns
 * those tickets first).
 */
export async function softDeleteTicketStatus(id: TicketStatusId): Promise<void> {
  log.debug({ status_id: id }, 'delete ticket status')
  const existing = await db.query.ticketStatuses.findFirst({
    where: and(eq(ticketStatuses.id, id), isNull(ticketStatuses.deletedAt)),
  })
  if (!existing) throw new NotFoundError('STATUS_NOT_FOUND', `Ticket status ${id} not found`)

  if (existing.isDefault) {
    throw new ForbiddenError(
      'CANNOT_DELETE_DEFAULT',
      'Cannot delete the default status. Set another status as default first.'
    )
  }

  const [{ count: categoryCount }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(ticketStatuses)
    .where(and(eq(ticketStatuses.category, existing.category), isNull(ticketStatuses.deletedAt)))
  if (Number(categoryCount) <= 1) {
    throw new ForbiddenError(
      'CANNOT_DELETE_LAST_IN_CATEGORY',
      `Cannot delete the last '${existing.category}' status.`
    )
  }

  const [{ count: usage }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(tickets)
    .where(and(eq(tickets.statusId, id), isNull(tickets.deletedAt)))
  if (Number(usage) > 0) {
    // The count crosses as a refusal value, so the page words the refusal itself.
    throw Object.assign(
      new ForbiddenError(
        'CANNOT_DELETE_IN_USE',
        `Cannot delete status. ${Number(usage)} ticket(s) use it. Reassign them first.`
      ),
      { values: { count: Number(usage) } }
    )
  }

  await db
    .update(ticketStatuses)
    .set({ deletedAt: new Date() })
    .where(and(eq(ticketStatuses.id, id), isNull(ticketStatuses.deletedAt)))
}
