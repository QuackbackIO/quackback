/**
 * SegmentService - Business logic for user segmentation
 *
 * Supports manual segments (admin-assigned) and dynamic segments
 * (rule-based, evaluated and cached in user_segments).
 *
 * Dynamic evaluation translates rules into efficient SQL queries
 * rather than loading all users into memory.
 */

import {
  db,
  eq,
  and,
  inArray,
  isNull,
  sql,
  asc,
  segments,
  userSegments,
  principal as principalTable,
} from '@/lib/server/db'
import type { SegmentId, PrincipalId } from '@quackback/ids'
import { createId } from '@quackback/ids'
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  withRefusalValues,
} from '@/lib/shared/errors'
import { recordAuditEvent, type AuditActor } from '@/lib/server/audit/log'
import { isUniqueViolation } from '@/lib/server/utils/pg-error'
import { isValidSegmentSlug, SEGMENT_SLUG_MAX } from '@/lib/shared/schemas/segments'
import { forgetRequestSegmentIds } from '@/lib/server/auth/request-session'
import { slugify } from '@/lib/shared/utils/slugify'
import type {
  Segment,
  SegmentWithCount,
  SegmentSummary,
  CreateSegmentInput,
  UpdateSegmentInput,
} from './segment.types'
import type { EvaluationSchedule, SegmentRules, SegmentWeightConfig } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { parseCron } from '@/lib/server/jobs/cron'
import { segmentSyncLockKey } from './segment-sync-lock'

const log = logger.child({ component: 'segments' })

// ============================================
// Helpers
// ============================================

/**
 * Refuse a schedule the segment scheduler could not run: it is checked with
 * the scheduler's own parser, so a saved schedule never fails silently later.
 */
function assertRunnableSchedule(schedule: EvaluationSchedule | null | undefined): void {
  if (!schedule) return
  try {
    parseCron(schedule.pattern)
  } catch {
    throw new ValidationError('VALIDATION_ERROR', 'Must be a valid cron expression')
  }
}

function rowToSegment(row: {
  id: string
  name: string
  slug: string
  description: string | null
  type: string
  color: string
  rules: unknown
  evaluationSchedule?: unknown
  weightConfig?: unknown
  createdAt: Date
  updatedAt: Date
}): Segment {
  return {
    id: row.id as SegmentId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    type: row.type as 'manual' | 'dynamic',
    color: row.color,
    rules: (row.rules as SegmentRules) ?? null,
    evaluationSchedule: (row.evaluationSchedule as EvaluationSchedule) ?? null,
    weightConfig: (row.weightConfig as SegmentWeightConfig) ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

async function isSlugTaken(slug: string): Promise<boolean> {
  const collision = await db.query.segments.findFirst({
    where: and(eq(segments.slug, slug), isNull(segments.deletedAt)),
    columns: { id: true },
  })
  return !!collision
}

/**
 * Build a unique segment slug from a display name. Probes the DB for
 * collisions and appends a numeric suffix until a free slug is found. Every
 * candidate fits SEGMENT_SLUG_MAX: the base is cut to leave room for the
 * suffix.
 */
async function uniqueSegmentSlug(name: string): Promise<string> {
  const base = slugify(name, { maxLength: SEGMENT_SLUG_MAX }) || 'segment'
  let candidate = base
  let counter = 2
  while (await isSlugTaken(candidate)) {
    const suffix = `-${counter}`
    candidate = `${base.slice(0, SEGMENT_SLUG_MAX - suffix.length).replace(/-+$/, '')}${suffix}`
    counter++
  }
  return candidate
}

function duplicateSlug(slug: string): ConflictError {
  return new ConflictError('DUPLICATE_SLUG', `A segment with slug "${slug}" already exists`)
}

/** Refuse a malformed slug, or one another live segment holds. */
async function assertSlugAvailable(slug: string): Promise<void> {
  if (!isValidSegmentSlug(slug)) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      `Segment slug must be 1 to ${SEGMENT_SLUG_MAX} lowercase letters, digits or hyphens`
    )
  }
  if (await isSlugTaken(slug)) throw duplicateSlug(slug)
}

/** The fields a segment's audit rows record before and after a change. */
function auditView(segment: Segment) {
  return { name: segment.name, slug: segment.slug, description: segment.description }
}

// ============================================
// CRUD
// ============================================

/**
 * List all active segments with member counts.
 */
export async function listSegments(): Promise<SegmentWithCount[]> {
  const memberCounts = db
    .select({
      segmentId: userSegments.segmentId,
      count: sql<number>`count(*)::int`.as('member_count'),
    })
    .from(userSegments)
    .groupBy(userSegments.segmentId)
    .as('member_counts')

  const rows = await db
    .select({
      id: segments.id,
      name: segments.name,
      slug: segments.slug,
      description: segments.description,
      type: segments.type,
      color: segments.color,
      rules: segments.rules,
      evaluationSchedule: segments.evaluationSchedule,
      weightConfig: segments.weightConfig,
      createdAt: segments.createdAt,
      updatedAt: segments.updatedAt,
      memberCount: sql<number>`COALESCE(${memberCounts.count}, 0)`,
    })
    .from(segments)
    .leftJoin(memberCounts, eq(memberCounts.segmentId, segments.id))
    .where(isNull(segments.deletedAt))
    .orderBy(asc(segments.name))

  return rows.map((row) => ({
    ...rowToSegment(row),
    memberCount: Number(row.memberCount),
  }))
}

/**
 * Get a single segment by ID.
 */
export async function getSegment(
  segmentId: SegmentId,
  executor: typeof db | import('@/lib/server/db').Transaction = db
): Promise<Segment | null> {
  const row = await executor.query.segments.findFirst({
    where: and(eq(segments.id, segmentId), isNull(segments.deletedAt)),
  })
  if (!row) return null
  return rowToSegment(row)
}

/**
 * Create a new segment. An explicit slug is stored as given; without one the
 * slug is derived from the name.
 */
export async function createSegment(
  input: CreateSegmentInput,
  actor: AuditActor | null = null,
  headers?: Headers
): Promise<Segment> {
  if (!input.name?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'Segment name is required')
  }
  if (input.type === 'dynamic' && (!input.rules || !input.rules.conditions?.length)) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Dynamic segments require at least one rule condition'
    )
  }
  if (input.type === 'dynamic') assertRunnableSchedule(input.evaluationSchedule)

  const id = createId('segment') as SegmentId
  const name = input.name.trim()
  if (input.slug !== undefined) await assertSlugAvailable(input.slug)
  const slug = input.slug ?? (await uniqueSegmentSlug(name))

  const [row] = await db
    .insert(segments)
    .values({
      id,
      name,
      slug,
      description: input.description?.trim() || null,
      type: input.type,
      color: input.color ?? '#6b7280',
      rules: input.type === 'dynamic' ? (input.rules ?? null) : null,
      evaluationSchedule: input.type === 'dynamic' ? (input.evaluationSchedule ?? null) : null,
      weightConfig: input.weightConfig ?? null,
    })
    .returning()
    .catch((err: unknown) => {
      throw isUniqueViolation(err) ? duplicateSlug(slug) : err
    })

  const segment = rowToSegment(row)
  if (actor) {
    await recordAuditEvent({
      event: 'segment.created',
      actor,
      headers,
      target: { type: 'segment', id },
      after: auditView(segment),
    })
  }
  return segment
}

/**
 * Update an existing segment. The slug is the stable key widget tokens and
 * REST callers address the segment by: it changes only when `input.slug` is
 * given and differs, never because the name changed.
 */
export async function updateSegment(
  segmentId: SegmentId,
  input: UpdateSegmentInput,
  actor: AuditActor | null = null,
  headers?: Headers
): Promise<Segment> {
  const existing = await getSegment(segmentId)
  if (!existing) {
    throw new NotFoundError('SEGMENT_NOT_FOUND', `Segment ${segmentId} not found`)
  }
  // A dynamic segment without rules matches no one, so its next evaluation
  // would remove every member: the same refusal as create.
  if (
    existing.type === 'dynamic' &&
    input.rules !== undefined &&
    !input.rules?.conditions?.length
  ) {
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Dynamic segments require at least one rule condition'
    )
  }
  assertRunnableSchedule(input.evaluationSchedule)

  const updates: Partial<typeof segments.$inferInsert> = {}
  if (input.name !== undefined) updates.name = input.name.trim()
  if (input.slug !== undefined && input.slug !== existing.slug) {
    await assertSlugAvailable(input.slug)
    updates.slug = input.slug
  }
  if (input.description !== undefined) updates.description = input.description
  if (input.color !== undefined) updates.color = input.color
  if (input.rules !== undefined) updates.rules = input.rules
  if (input.evaluationSchedule !== undefined) updates.evaluationSchedule = input.evaluationSchedule
  if (input.weightConfig !== undefined) updates.weightConfig = input.weightConfig

  if (Object.keys(updates).length === 0) {
    return existing
  }

  const [row] = await db
    .update(segments)
    .set(updates)
    .where(eq(segments.id, segmentId))
    .returning()
    .catch((err: unknown) => {
      throw isUniqueViolation(err) && updates.slug ? duplicateSlug(updates.slug) : err
    })

  const segment = rowToSegment(row)
  const before = auditView(existing)
  const after = auditView(segment)
  // The audit row records name, slug and description: a save that changed
  // none of them (rules only, or nothing) has nothing to record.
  if (actor && JSON.stringify(before) !== JSON.stringify(after)) {
    await recordAuditEvent({
      event: 'segment.updated',
      actor,
      headers,
      target: { type: 'segment', id: segmentId },
      before,
      after,
    })
  }
  return segment
}

/**
 * Soft-delete a segment and its membership records, then remove its
 * evaluation schedule.
 *
 * Refused with SEGMENT_IN_USE while a board's active access lets the segment
 * in: deleting it would shut that board's members out.
 */
export async function deleteSegment(
  segmentId: SegmentId,
  actor: AuditActor | null = null,
  headers?: Headers
): Promise<void> {
  const existing = await getSegment(segmentId)
  if (!existing) {
    throw new NotFoundError('SEGMENT_NOT_FOUND', `Segment ${segmentId} not found`)
  }
  const { findBoardsReferencingSegment } = await import('@/lib/server/domains/boards/board.service')

  await db.transaction(async (tx) => {
    // Shut out evaluations of this segment: one still open would write a
    // membership after the delete below, or deadlock with it.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${segmentSyncLockKey(segmentId)})`)
    const referencing = await findBoardsReferencingSegment(tx, segmentId)
    if (referencing.length > 0) {
      const names = referencing.map((board) => `"${board.name}"`).join(', ')
      throw withRefusalValues(
        new ConflictError(
          'SEGMENT_IN_USE',
          `This segment controls access to these boards: ${names}. Remove it from those boards first.`
        ),
        { names }
      )
    }
    await tx.delete(userSegments).where(eq(userSegments.segmentId, segmentId))
    await tx.update(segments).set({ deletedAt: new Date() }).where(eq(segments.id, segmentId))
  })
  forgetRequestSegmentIds()

  await import('@/lib/server/events/segment-scheduler')
    .then(({ removeSegmentEvaluationSchedule }) => removeSegmentEvaluationSchedule(segmentId))
    .catch((err) => log.error({ err }, 'failed to remove segment evaluation schedule'))

  if (actor) {
    await recordAuditEvent({
      event: 'segment.deleted',
      actor,
      headers,
      target: { type: 'segment', id: segmentId },
      before: auditView(existing),
    })
  }
}

// ============================================
// Manual Membership Management
// ============================================

/**
 * Assign users to a manual segment (bulk). Idempotent under the source-
 * priority guard: existing rows with a stickier source (manual=manual) stay
 * untouched, but a row currently held by sso/widget/dynamic is *promoted*
 * to manual so a later widget-claim drop or re-evaluation can't silently
 * revoke the admin's assignment.
 *
 * Routes through `addMember` so audit, priority, and source provenance
 * stay consistent with the ingestion paths. The previous
 * `onConflictDoNothing` insert left a widget- or dynamic-sourced row
 * reachable by its source's removal: see segment-membership.service.ts.
 */
export async function assignUsersToSegment(
  segmentId: SegmentId,
  principalIds: PrincipalId[],
  actor: AuditActor | null = null,
  headers?: Headers
): Promise<{ assigned: number }> {
  const segment = await getSegment(segmentId)
  if (!segment) {
    throw new NotFoundError('SEGMENT_NOT_FOUND', `Segment ${segmentId} not found`)
  }
  if (segment.type !== 'manual') {
    throw new ForbiddenError(
      'SEGMENT_TYPE_ERROR',
      'Cannot manually assign users to a dynamic segment'
    )
  }
  if (principalIds.length === 0) return { assigned: 0 }

  // Validate principal ids up-front so one missing id doesn't FK-violate
  // mid-loop and abort the bulk. The REST endpoint has this; the admin
  // UI path used to throw on the first bad id (UX surprise where ~half
  // the click "succeeded" but the rest silently didn't).
  const validatedRows = await db
    .select({ id: principalTable.id })
    .from(principalTable)
    .where(inArray(principalTable.id, principalIds))
  const validIds = new Set(validatedRows.map((r) => String(r.id)))
  const known = principalIds.filter((id) => validIds.has(id))
  if (known.length === 0) return { assigned: 0 }

  const { addMember } = await import('./segment-membership.service')
  for (const principalId of known) {
    await addMember({
      principalId,
      segmentId,
      source: 'manual',
      // Pass the caller's actor so admin-triggered bulk adds emit
      // segment.member.added audit rows. System / unauthenticated
      // callers pass null and the audit no-ops by design.
      actor,
      headers,
    })
  }
  return { assigned: known.length }
}

/**
 * Remove users from a manual segment (bulk).
 */
export async function removeUsersFromSegment(
  segmentId: SegmentId,
  principalIds: PrincipalId[],
  actor: AuditActor | null = null,
  headers?: Headers
): Promise<{ removed: number; removedPrincipalIds: PrincipalId[] }> {
  const segment = await getSegment(segmentId)
  if (!segment) {
    throw new NotFoundError('SEGMENT_NOT_FOUND', `Segment ${segmentId} not found`)
  }
  if (segment.type !== 'manual') {
    throw new ForbiddenError(
      'SEGMENT_TYPE_ERROR',
      'Cannot manually remove users from a dynamic segment'
    )
  }
  if (principalIds.length === 0) return { removed: 0, removedPrincipalIds: [] }

  // The previous implementation skipped removeMember for the bulk path
  // and went straight to a single DELETE — which meant every admin
  // bulk-remove was invisible in the audit log, while the sibling
  // assignUsersToSegment path correctly emits one audit row per add.
  // Returning() lets us tell the audit row exactly which principals
  // were actually removed (the inArray may not match every id).
  const removedRows = await db
    .delete(userSegments)
    .where(
      and(eq(userSegments.segmentId, segmentId), inArray(userSegments.principalId, principalIds))
    )
    .returning({ principalId: userSegments.principalId })
  forgetRequestSegmentIds()

  if (actor && removedRows.length > 0) {
    for (const row of removedRows) {
      await recordAuditEvent({
        event: 'segment.member.removed',
        actor,
        headers,
        target: { type: 'segment', id: segmentId },
        metadata: { principalId: row.principalId, source: 'manual-bulk' },
      })
    }
  }
  return {
    removed: removedRows.length,
    removedPrincipalIds: removedRows.map((row) => row.principalId as PrincipalId),
  }
}

// ============================================
// User → Segments Lookup
// ============================================

/**
 * Get all segments a portal user belongs to (summaries).
 */
export async function getUserSegments(principalId: PrincipalId): Promise<SegmentSummary[]> {
  const rows = await db
    .select({
      id: segments.id,
      name: segments.name,
      color: segments.color,
      type: segments.type,
    })
    .from(userSegments)
    .innerJoin(segments, eq(userSegments.segmentId, segments.id))
    .where(and(eq(userSegments.principalId, principalId), isNull(segments.deletedAt)))
    .orderBy(asc(segments.name))

  return rows.map((row) => ({
    id: row.id as SegmentId,
    name: row.name,
    color: row.color,
    type: row.type as 'manual' | 'dynamic',
  }))
}

/**
 * Get the set of principal IDs that belong to any of the given segments (for filtering).
 * Returns null if segmentIds is empty (meaning: no filter applied).
 */
export async function getPrincipalIdsInSegments(
  segmentIds: SegmentId[]
): Promise<Set<string> | null> {
  if (segmentIds.length === 0) return null

  const rows = await db
    .select({ principalId: userSegments.principalId })
    .from(userSegments)
    .where(inArray(userSegments.segmentId, segmentIds))

  return new Set(rows.map((r) => r.principalId))
}
