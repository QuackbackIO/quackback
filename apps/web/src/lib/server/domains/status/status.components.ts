/**
 * Status component groups, component lists and ordering. Creating, editing
 * and deleting a component (a monitor) is in status.monitors.ts; a service's
 * status is decided in status.recompute.ts.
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
import { toComponentRow } from './status.monitor-row'
import type {
  CreateStatusComponentGroupInput,
  UpdateStatusComponentGroupInput,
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
      shareIncident: input.shareIncident ?? true,
      position: await nextPosition(statusComponentGroups, statusComponentGroups.position),
    })
    .returning()

  return {
    id: group.id,
    name: group.name,
    position: group.position,
    collapsed: group.collapsed,
    shareIncident: group.shareIncident,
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
  if (input.shareIncident !== undefined) updateData.shareIncident = input.shareIncident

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
    shareIncident: g.shareIncident,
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

export {
  createStatusComponent,
  updateStatusComponent,
  deleteStatusComponent,
  setStatusMonitorPaused,
} from './status.monitors'
