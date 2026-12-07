/**
 * StatusService - Business logic for status operations
 *
 * This service handles all status-related business logic including:
 * - Status creation and updates
 * - Status deletion with validation
 * - Reordering statuses
 * - Managing default status
 * - Validation
 */

import {
  db,
  eq,
  and,
  isNull,
  inArray,
  sql,
  posts,
  postStatuses,
  roadmapColumns,
  asc,
} from '@/lib/server/db'
import { toUuid, type PostStatusId } from '@quackback/ids'
import { assertHexColor, positionCaseSql } from '@/lib/server/utils'
import {
  NotFoundError,
  ValidationError,
  ConflictError,
  ForbiddenError,
  InternalError,
} from '@/lib/shared/errors'
import type { Status, CreateStatusInput, UpdateStatusInput } from './status.types'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'statuses' })

/**
 * Atomically set a status as default, unsetting all others in a single query.
 * This prevents race conditions where concurrent requests could result in
 * multiple defaults or no defaults.
 */
async function setStatusAsDefaultAtomic(statusId: PostStatusId): Promise<void> {
  const statusUuid = toUuid(statusId)
  await db.execute(sql`
    UPDATE post_statuses
    SET is_default = (id = ${statusUuid})
    WHERE is_default = true OR id = ${statusUuid}
  `)
}

/**
 * Create a new status
 */
export async function createStatus(input: CreateStatusInput): Promise<Status> {
  log.debug({ slug: input.slug }, 'create status')
  // Validate input
  if (!input.name?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'Name is required')
  }
  if (input.name.length > 50) {
    throw new ValidationError('VALIDATION_ERROR', 'Name must be 50 characters or less')
  }
  if (!input.slug?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'Slug is required')
  }
  if (input.slug.length > 50) {
    throw new ValidationError('VALIDATION_ERROR', 'Slug must be 50 characters or less')
  }
  if (!/^[a-z0-9_]+$/.test(input.slug)) {
    throw new ValidationError('VALIDATION_ERROR', 'Slug must be lowercase with underscores only')
  }
  if (!input.color?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'Color is required')
  }
  assertHexColor(input.color, 'Color must be in hex format (e.g., #3b82f6)')

  // Check if a live status has the slug (a deleted status frees its slug)
  const existingStatus = await db.query.postStatuses.findFirst({
    where: and(eq(postStatuses.slug, input.slug), isNull(postStatuses.deletedAt)),
  })
  if (existingStatus) {
    throw new ConflictError('DUPLICATE_SLUG', `A status with slug '${input.slug}' already exists`)
  }

  // Create the status
  const [status] = await db
    .insert(postStatuses)
    .values({
      name: input.name.trim(),
      slug: input.slug.trim(),
      color: input.color,
      category: input.category,
      position: input.position ?? 0,
      showOnRoadmap: input.showOnRoadmap ?? false,
      isDefault: input.isDefault ?? false,
    })
    .returning()

  // If this is marked as default, ensure only one default exists (atomic operation)
  if (input.isDefault) {
    await setStatusAsDefaultAtomic(status.id)
  }

  return status
}

/**
 * Update an existing status
 */
export async function updateStatus(id: PostStatusId, input: UpdateStatusInput): Promise<Status> {
  log.debug({ status_id: id }, 'update status')
  // Get existing status (moved outside transaction for HTTP-driver compatibility)
  const existingStatus = await db.query.postStatuses.findFirst({
    where: and(eq(postStatuses.id, id), isNull(postStatuses.deletedAt)),
  })
  if (!existingStatus) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${id} not found`)
  }

  // Validate input
  if (input.name !== undefined) {
    if (!input.name.trim()) {
      throw new ValidationError('VALIDATION_ERROR', 'Name cannot be empty')
    }
    if (input.name.length > 50) {
      throw new ValidationError('VALIDATION_ERROR', 'Name must be 50 characters or less')
    }
  }
  if (input.color !== undefined) {
    if (!input.color.trim()) {
      throw new ValidationError('VALIDATION_ERROR', 'Color cannot be empty')
    }
    assertHexColor(input.color, 'Color must be in hex format (e.g., #3b82f6)')
  }

  // The workspace always keeps one default: it moves by marking another
  // status default, never by unsetting the current one.
  if (input.isDefault === false && existingStatus.isDefault) {
    throw new ConflictError(
      'CANNOT_UNSET_DEFAULT',
      'Cannot unset the default status. Mark another status as default instead.'
    )
  }

  // If setting as default, use atomic operation to prevent race conditions
  if (input.isDefault === true) {
    await setStatusAsDefaultAtomic(id)
  }

  // Build update data
  const updateData: Partial<Status> = {}
  if (input.name !== undefined) updateData.name = input.name.trim()
  if (input.color !== undefined) updateData.color = input.color
  if (input.showOnRoadmap !== undefined) updateData.showOnRoadmap = input.showOnRoadmap
  if (input.isDefault === false) updateData.isDefault = false

  // Nothing left to write (only ignored fields, or only isDefault: true, which
  // the atomic swap above already applied): answer the row as it now stands.
  if (Object.keys(updateData).length === 0) return getStatusById(id)

  // Update the status
  const [updatedStatus] = await db
    .update(postStatuses)
    .set(updateData)
    .where(eq(postStatuses.id, id))
    .returning()

  if (!updatedStatus) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${id} not found`)
  }

  return updatedStatus
}

/**
 * Soft delete a status
 *
 * Sets deletedAt timestamp instead of removing the row, and takes the
 * status's column off every roadmap in the same transaction: a deleted status
 * disappears everywhere, so no roadmap keeps a column nobody can fill or edit.
 */
export async function deleteStatus(id: PostStatusId): Promise<void> {
  log.debug({ status_id: id }, 'delete status')
  // Get existing status (moved outside transaction for HTTP-driver compatibility)
  const existingStatus = await db.query.postStatuses.findFirst({
    where: and(eq(postStatuses.id, id), isNull(postStatuses.deletedAt)),
  })
  if (!existingStatus) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${id} not found`)
  }

  // Check if status is the default
  if (existingStatus.isDefault) {
    throw new ForbiddenError(
      'CANNOT_DELETE_DEFAULT',
      'Cannot delete the default status. Set another status as default first.'
    )
  }

  // Check if any non-deleted posts are using this status
  const result = await db
    .select({ count: sql<number>`count(*)` })
    .from(posts)
    .where(and(eq(posts.statusId, id), isNull(posts.deletedAt)))

  const usageCount = Number(result[0].count)
  if (usageCount > 0) {
    // The count crosses as a refusal value, so the page words the refusal itself.
    throw Object.assign(
      new ForbiddenError(
        'CANNOT_DELETE_IN_USE',
        `Cannot delete status. ${usageCount} post(s) are using this status. Reassign them first.`
      ),
      { values: { count: usageCount } }
    )
  }

  await db.transaction(async (tx) => {
    const deleteResult = await tx
      .update(postStatuses)
      .set({ deletedAt: new Date() })
      .where(and(eq(postStatuses.id, id), isNull(postStatuses.deletedAt)))
      .returning({ id: postStatuses.id })

    if (deleteResult.length === 0) {
      throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${id} not found`)
    }

    await tx.delete(roadmapColumns).where(eq(roadmapColumns.statusId, id))
  })
}

/**
 * Get a status by ID
 */
export async function getStatusById(id: PostStatusId): Promise<Status> {
  const status = await db.query.postStatuses.findFirst({
    where: and(eq(postStatuses.id, id), isNull(postStatuses.deletedAt)),
  })
  if (!status) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${id} not found`)
  }

  return status
}

/**
 * List all statuses for the organization (excludes soft-deleted)
 */
export async function listStatuses(): Promise<Status[]> {
  const statuses = await db.query.postStatuses.findMany({
    where: isNull(postStatuses.deletedAt),
    orderBy: [
      // Order by category (active, complete, closed) then position
      sql`CASE
        WHEN ${postStatuses.category} = 'active' THEN 0
        WHEN ${postStatuses.category} = 'complete' THEN 1
        WHEN ${postStatuses.category} = 'closed' THEN 2
      END`,
      asc(postStatuses.position),
    ],
  })

  return statuses
}

/**
 * Reorder statuses within a category
 * Uses a single batch UPDATE with CASE WHEN for efficiency
 */
export async function reorderStatuses(ids: PostStatusId[]): Promise<void> {
  log.debug({ count: ids?.length ?? 0 }, 'reorder statuses')
  // Validate input
  if (!ids || ids.length === 0) {
    throw new ValidationError('VALIDATION_ERROR', 'Status IDs are required')
  }

  await db
    .update(postStatuses)
    .set({ position: positionCaseSql(postStatuses.id, ids) })
    .where(inArray(postStatuses.id, ids))
}

/**
 * Set a status as the default for new posts
 */
export async function setDefaultStatus(id: PostStatusId): Promise<Status> {
  log.debug({ status_id: id }, 'set default status')
  // Get existing status to verify it exists (moved outside transaction for HTTP-driver compatibility)
  const existingStatus = await db.query.postStatuses.findFirst({
    where: eq(postStatuses.id, id),
  })
  if (!existingStatus) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${id} not found`)
  }

  // Set as default atomically to prevent race conditions
  await setStatusAsDefaultAtomic(id)

  // Fetch and return the updated status
  const updatedStatus = await db.query.postStatuses.findFirst({
    where: eq(postStatuses.id, id),
  })
  if (!updatedStatus) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with ID ${id} not found`)
  }

  return updatedStatus
}

/**
 * Get the default status for new posts
 */
export async function getDefaultStatus(): Promise<Status | null> {
  const defaultStatus = await db.query.postStatuses.findFirst({
    where: eq(postStatuses.isDefault, true),
  })

  return defaultStatus ?? null
}

/**
 * Get a status by slug
 */
export async function getStatusBySlug(slug: string): Promise<Status> {
  const status = await db.query.postStatuses.findFirst({
    where: and(eq(postStatuses.slug, slug), isNull(postStatuses.deletedAt)),
  })
  if (!status) {
    throw new NotFoundError('STATUS_NOT_FOUND', `Status with slug '${slug}' not found`)
  }

  return status
}

/**
 * List all statuses (public, no authentication required).
 */
export async function listPublicStatuses(): Promise<Status[]> {
  try {
    return await db.query.postStatuses.findMany({
      where: isNull(postStatuses.deletedAt),
      orderBy: [asc(postStatuses.category), asc(postStatuses.position)],
    })
  } catch (error) {
    log.error({ err: error }, 'list public statuses failed')
    throw new InternalError(
      'DATABASE_ERROR',
      `Failed to fetch statuses: ${error instanceof Error ? error.message : 'Unknown error'}`,
      error
    )
  }
}
