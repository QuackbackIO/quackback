/**
 * Status component + group CRUD. A service's status is decided in
 * status.recompute.ts.
 */
import { invalidatePlanLimits } from '@/lib/server/domains/plan-limits/plan-limits.cache'
import {
  db,
  eq,
  and,
  inArray,
  isNull,
  asc,
  statusComponentGroups,
  statusComponents,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import type { StatusComponentId, StatusComponentGroupId } from '@quackback/ids'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import {
  assertTrimmedName,
  nextPosition,
  positionCaseSql,
  retryOnDeadlock,
} from '@/lib/server/utils'
import { recompute } from './status.recompute'
import type {
  CreateStatusComponentGroupInput,
  UpdateStatusComponentGroupInput,
  CreateStatusComponentInput,
  UpdateStatusComponentInput,
  StatusComponentGroupWithComponents,
  StatusComponentRow,
} from './status.types'

function validateName(name: string, label: string): string {
  return assertTrimmedName(
    name,
    {
      required: `${label} name is required`,
      tooLong: `${label} name must not exceed 200 characters`,
    },
    200
  )
}

function toComponentRow(row: typeof statusComponents.$inferSelect): StatusComponentRow {
  return {
    id: row.id,
    groupId: row.groupId,
    name: row.name,
    description: row.description,
    status: row.status,
    position: row.position,
    showUptime: row.showUptime,
    segmentIds: row.segmentIds,
  }
}

// ============================================================================
// Groups
// ============================================================================

export async function createStatusComponentGroup(
  input: CreateStatusComponentGroupInput
): Promise<StatusComponentGroupWithComponents> {
  const name = validateName(input.name, 'Group')
  const [group] = await db
    .insert(statusComponentGroups)
    .values({
      name,
      collapsed: input.collapsed ?? false,
      position: await nextPosition(statusComponentGroups, statusComponentGroups.position),
    })
    .returning()

  return {
    id: group.id,
    name: group.name,
    position: group.position,
    collapsed: group.collapsed,
    components: [],
  }
}

export async function updateStatusComponentGroup(
  id: StatusComponentGroupId,
  input: UpdateStatusComponentGroupInput
): Promise<void> {
  const updateData: Record<string, unknown> = { updatedAt: new Date() }
  if (input.name !== undefined) updateData.name = validateName(input.name, 'Group')
  if (input.collapsed !== undefined) updateData.collapsed = input.collapsed

  const result = await db
    .update(statusComponentGroups)
    .set(updateData)
    .where(eq(statusComponentGroups.id, id))
    .returning({ id: statusComponentGroups.id })

  if (result.length === 0) {
    throw new NotFoundError('STATUS_GROUP_NOT_FOUND', `Status component group ${id} not found`)
  }
}

/** Hard delete — components in the group fall back to ungrouped (FK ON DELETE SET NULL). */
export async function deleteStatusComponentGroup(id: StatusComponentGroupId): Promise<void> {
  // Its ON DELETE SET NULL updates the group's services in the order the
  // database scans them, which no lock order can fix, so against a recompute
  // sharing two or more of them Postgres may abort either side as a deadlock.
  // Each side retries (see recompute).
  const result = await retryOnDeadlock(() =>
    db
      .delete(statusComponentGroups)
      .where(eq(statusComponentGroups.id, id))
      .returning({ id: statusComponentGroups.id })
  )

  if (result.length === 0) {
    throw new NotFoundError('STATUS_GROUP_NOT_FOUND', `Status component group ${id} not found`)
  }
  await invalidatePlanLimits()
}

export async function reorderStatusComponentGroups(ids: StatusComponentGroupId[]): Promise<void> {
  if (!ids || ids.length === 0) {
    throw new ValidationError('VALIDATION_ERROR', 'Group IDs are required')
  }
  await db
    .update(statusComponentGroups)
    .set({ position: positionCaseSql(statusComponentGroups.id, ids) })
    .where(inArray(statusComponentGroups.id, ids))
  await invalidatePlanLimits()
}

/** Admin (unfiltered) list — groups with their non-deleted components, ordered. */
export async function listStatusComponentGroupsWithComponents(): Promise<
  StatusComponentGroupWithComponents[]
> {
  const groups = await db.query.statusComponentGroups.findMany({
    orderBy: [asc(statusComponentGroups.position)],
  })
  const components = await db.query.statusComponents.findMany({
    where: componentReadFilter('team'),
    orderBy: [asc(statusComponents.position)],
  })

  const byGroup = new Map<StatusComponentGroupId, StatusComponentRow[]>()
  for (const c of components) {
    if (!c.groupId) continue
    const list = byGroup.get(c.groupId) ?? []
    list.push(toComponentRow(c))
    byGroup.set(c.groupId, list)
  }

  return groups.map((g) => ({
    id: g.id,
    name: g.name,
    position: g.position,
    collapsed: g.collapsed,
    components: byGroup.get(g.id) ?? [],
  }))
}

export async function listUngroupedStatusComponents(): Promise<StatusComponentRow[]> {
  const components = await db.query.statusComponents.findMany({
    where: and(componentReadFilter('team'), isNull(statusComponents.groupId)),
    orderBy: [asc(statusComponents.position)],
  })
  return components.map(toComponentRow)
}

// ============================================================================
// Components
// ============================================================================

export async function createStatusComponent(
  input: CreateStatusComponentInput
): Promise<StatusComponentRow> {
  const name = validateName(input.name, 'Component')
  const position = await nextPosition(statusComponents, statusComponents.position)
  // The status it is created at is the one a person set (manual_status), and
  // the page shows it through recompute. A service created at operational has
  // nothing to record: uptime starts from operational. Created at any other
  // status, it records that status as a change from operational, like the
  // same status set a moment later, so its uptime bar and webhooks see it.
  // One transaction, so the service never exists without them.
  const component = await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      const [created] = await tx
        .insert(statusComponents)
        .values({
          name,
          description: input.description ?? null,
          groupId: input.groupId ?? null,
          status: 'operational',
          manualStatus: input.status ?? 'operational',
          showUptime: input.showUptime ?? true,
          segmentIds: input.segmentIds ?? [],
          position,
        })
        .returning()
      await recompute(created.id, tx, { source: input.source ?? 'manual' })
      const [row] = await tx
        .select()
        .from(statusComponents)
        .where(and(eq(statusComponents.id, created.id), componentReadFilter('team')))
      return row
    })
  )

  await invalidatePlanLimits()
  return toComponentRow(component)
}

async function getComponentOrThrow(id: StatusComponentId) {
  const existing = await db.query.statusComponents.findFirst({
    where: and(eq(statusComponents.id, id), componentReadFilter('team')),
  })
  if (!existing) {
    throw new NotFoundError('STATUS_COMPONENT_NOT_FOUND', `Status component ${id} not found`)
  }
  return existing
}

export async function updateStatusComponent(
  id: StatusComponentId,
  input: UpdateStatusComponentInput
): Promise<StatusComponentRow> {
  await getComponentOrThrow(id)

  const updateData: Record<string, unknown> = { updatedAt: new Date() }
  if (input.name !== undefined) updateData.name = validateName(input.name, 'Component')
  if (input.description !== undefined) updateData.description = input.description
  if (input.groupId !== undefined) updateData.groupId = input.groupId
  if (input.showUptime !== undefined) updateData.showUptime = input.showUptime
  if (input.segmentIds !== undefined) updateData.segmentIds = input.segmentIds

  const [updated] = await db
    .update(statusComponents)
    .set(updateData)
    .where(eq(statusComponents.id, id))
    .returning()

  return toComponentRow(updated)
}

/** Soft delete — keeps incident history (affected-component links) readable.
 *  Lifecycle writes skip a deleted component (recompute), and
 *  the admin incident detail and templates leave it out, so an open incident
 *  that used it still resolves, and the editor stops resubmitting it. */
export async function deleteStatusComponent(id: StatusComponentId): Promise<void> {
  const result = await db
    .update(statusComponents)
    .set({ deletedAt: new Date() })
    .where(and(eq(statusComponents.id, id), isNull(statusComponents.deletedAt)))
    .returning({ id: statusComponents.id })

  if (result.length === 0) {
    throw new NotFoundError('STATUS_COMPONENT_NOT_FOUND', `Status component ${id} not found`)
  }
  await invalidatePlanLimits()
}

export async function reorderStatusComponents(ids: StatusComponentId[]): Promise<void> {
  if (!ids || ids.length === 0) {
    throw new ValidationError('VALIDATION_ERROR', 'Component IDs are required')
  }
  // Locked in id order first, like a lifecycle recompute takes them (see
  // recompute). A bare UPDATE locks rows in whatever order the database scans
  // them, so against a recompute sharing two or more of these services each
  // could hold one the other waits for.
  await retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      await tx
        .select({ id: statusComponents.id })
        .from(statusComponents)
        .where(
          and(
            inArray(statusComponents.id, ids),
            componentReadFilter('team', { includeDeleted: true })
          )
        )
        .orderBy(asc(statusComponents.id))
        .for('no key update')
      await tx
        .update(statusComponents)
        .set({ position: positionCaseSql(statusComponents.id, ids) })
        .where(inArray(statusComponents.id, ids))
    })
  )
  // Display order picks which components stay public over the cap.
  await invalidatePlanLimits()
}

// The event helpers live in status.events.ts; re-exported for the modules and
// tests that reach them here.
export { buildStatusEvent, writeStatusEvent, type StatusEventType } from './status.events'
