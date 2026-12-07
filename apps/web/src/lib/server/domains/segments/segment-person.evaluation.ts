/**
 * Re-evaluating dynamic segments for one person after their details changed.
 * The rules, the audience guards and the lock are the full evaluator's
 * (`segment.evaluation.ts`); only the scope is narrower.
 */
import { db, eq, and, isNull, sql, segments, userSegments } from '@/lib/server/db'
import type { PrincipalId, SegmentId } from '@quackback/ids'
import { forgetRequestSegmentIds } from '@/lib/server/auth/request-session'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { getSegment } from './segment.service'
import { segmentSyncLockKey } from './segment-sync-lock'
import { resolveMatchingPrincipals } from './segment.evaluation'
import {
  isWellFormedRules,
  segmentReadsChangedField,
  type PersonField,
} from './segment-person-fields'

const log = logger.child({ component: 'segment-evaluation' })

/** The queue a person's busy segments are handed to. Matches `jobs/definitions.ts`. */
export const SEGMENT_PERSON_EVALUATION_QUEUE = 'segment-person-evaluation'

/**
 * Attempts for the deferred job; `jobs/definitions.ts` holds the same number
 * and the retry delay, and says how long a full evaluation that outlasts.
 */
const SEGMENT_PERSON_EVALUATION_ATTEMPTS = 60

/** Orders the runs for one person on one segment; see `evaluateSegment`. */
function segmentPersonLockKey(
  segmentId: SegmentId,
  principalId: PrincipalId
): ReturnType<typeof sql> {
  return sql`hashtextextended(${`segment-person-sync:${segmentId}:${principalId}`}, 0)`
}

/**
 * The longest a run waits on a row another writer holds (a rules edit, a
 * manual add of the same membership). It never waits on a segment's sync lock.
 */
const ROW_WAIT_MS = 500

/** Postgres `lock_not_available`: a wait for a lock outlived `lock_timeout`. */
function isLockTimeout(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null
  return (e?.cause?.code ?? e?.code) === '55P03'
}

/** Stored rules of the wrong shape are skipped for this segment only, and said so. */
function warnMalformedRules(segmentId: SegmentId): void {
  log.warn({ segment_id: segmentId }, 'segment rules are malformed; segment skipped for person')
}

/** Segment ids a person joined and left in one re-evaluation. */
export interface PrincipalEvaluationResult {
  added: SegmentId[]
  removed: SegmentId[]
  /** Segments that were busy, handed to a job that settles the person later. */
  deferred: SegmentId[]
}

/** What one run over a list of segments did; `busy` segments were not looked at. */
export interface SegmentsEvaluationResult {
  added: SegmentId[]
  removed: SegmentId[]
  busy: SegmentId[]
}

/**
 * Re-evaluate one segment for one person in its own short transaction.
 * Resolves 'busy' without having read anything when the segment cannot be
 * evaluated right now.
 *
 * The run takes the segment's sync lock in shared mode, so runs for different
 * people never shut each other out, while a full evaluation (which takes it
 * exclusively) and a run for a person do. A full evaluation may have read its
 * matches before this person's write committed, so the run must act after it:
 * it does not wait (a waiting run holds a pool connection), it reports busy
 * and the caller tries again later. A second lock, on the segment and the
 * person, puts two runs for the same person in order, so the later write is
 * the one that sticks. Both are try-locks: no run ever waits on one.
 *
 * Rows another source holds (manual, api, widget, sso) are never touched; a
 * dynamic row is added on a match and removed on a miss.
 */
async function evaluateSegment(
  principalId: PrincipalId,
  segmentId: SegmentId
): Promise<'added' | 'removed' | 'unchanged' | 'busy'> {
  try {
    return await db.transaction(async (tx) => {
      const [locks] = (await tx.execute(sql`
        SELECT set_config('lock_timeout', ${`${ROW_WAIT_MS}ms`}, true),
               pg_try_advisory_xact_lock_shared(${segmentSyncLockKey(segmentId)}) AS segment,
               pg_try_advisory_xact_lock(${segmentPersonLockKey(segmentId, principalId)}) AS person
      `)) as unknown as Array<{ segment: boolean; person: boolean }>
      if (!locks.segment || !locks.person) return 'busy'
      await tx.execute(sql`SELECT id FROM segments WHERE ${eq(segments.id, segmentId)} FOR SHARE`)
      const segment = await getSegment(segmentId, tx)
      if (!segment || segment.type !== 'dynamic' || segment.rules === null) return 'unchanged'
      if (!isWellFormedRules(segment.rules)) {
        warnMalformedRules(segmentId)
        return 'unchanged'
      }
      if (segment.rules.conditions.length === 0) return 'unchanged'
      const matches = (await resolveMatchingPrincipals(segment.rules, tx, principalId)).length > 0
      const [current] = await tx
        .select({ addedBy: userSegments.addedBy })
        .from(userSegments)
        .where(
          and(eq(userSegments.segmentId, segmentId), eq(userSegments.principalId, principalId))
        )
      let joined: boolean | null = null
      if (matches && !current) {
        const inserted = await tx
          .insert(userSegments)
          .values({ principalId, segmentId, addedBy: 'dynamic' })
          .onConflictDoNothing()
          .returning({ principalId: userSegments.principalId })
        if (inserted.length > 0) joined = true
      } else if (!matches && current?.addedBy === 'dynamic') {
        const deleted = await tx
          .delete(userSegments)
          .where(
            and(
              eq(userSegments.segmentId, segmentId),
              eq(userSegments.principalId, principalId),
              eq(userSegments.addedBy, 'dynamic')
            )
          )
          .returning({ principalId: userSegments.principalId })
        if (deleted.length > 0) joined = false
      }
      if (joined === null) return 'unchanged'
      const { notifyUserSyncIntegrations } =
        await import('@/lib/server/integrations/user-sync-notify')
      await notifyUserSyncIntegrations(
        segment.name,
        joined ? [principalId] : [],
        joined ? [] : [principalId],
        { executor: tx, segmentId }
      )
      return joined ? 'added' : 'removed'
    })
  } catch (err) {
    if (isLockTimeout(err)) return 'busy'
    throw err
  }
}

/**
 * Re-evaluate the given segments for one person, each on its own. A segment
 * that fails is logged and the rest still run; a busy one is reported back.
 */
export async function evaluateSegmentsForPrincipal(
  principalId: PrincipalId,
  segmentIds: readonly SegmentId[]
): Promise<SegmentsEvaluationResult> {
  const result: SegmentsEvaluationResult = { added: [], removed: [], busy: [] }
  for (const segmentId of segmentIds) {
    try {
      const outcome = await evaluateSegment(principalId, segmentId)
      if (outcome === 'added') result.added.push(segmentId)
      if (outcome === 'removed') result.removed.push(segmentId)
      if (outcome === 'busy') result.busy.push(segmentId)
    } catch (err) {
      log.error(
        { err, segment_id: segmentId, principal_id: principalId },
        'segment evaluation for person failed'
      )
    }
  }
  if (result.added.length || result.removed.length) forgetRequestSegmentIds()
  return result
}

/**
 * Re-evaluate the live dynamic segments whose rules read a field in
 * `changedFields`, for one person, and sync only that person's dynamic rows.
 *
 * A segment that is busy (a full evaluation holds it, or another run for this
 * person is open) is not waited for: the person's run for it goes to the
 * `segment-person-evaluation` job, which retries until the segment is free.
 * The write this follows returns without it. A segment with malformed rules is
 * logged and skipped.
 */
export async function evaluateDynamicSegmentsForPrincipal(
  principalId: PrincipalId,
  changedFields: Iterable<PersonField>
): Promise<PrincipalEvaluationResult> {
  const changed = new Set(changedFields)
  if (changed.size === 0) return { added: [], removed: [], deferred: [] }

  // Read before any transaction opens: the rules here only choose which
  // segments to look at, and each is read again under its lock.
  const candidates = await db
    .select({ id: segments.id, rules: segments.rules })
    .from(segments)
    .where(and(eq(segments.type, 'dynamic'), isNull(segments.deletedAt)))
  const affected: SegmentId[] = []
  for (const candidate of candidates) {
    const segmentId = candidate.id as SegmentId
    try {
      if (candidate.rules !== null && !isWellFormedRules(candidate.rules)) {
        warnMalformedRules(segmentId)
      } else if (segmentReadsChangedField(candidate.rules, changed)) {
        affected.push(segmentId)
      }
    } catch (err) {
      log.error(
        { err, segment_id: segmentId, principal_id: principalId },
        'segment evaluation for person failed'
      )
    }
  }

  const { added, removed, busy } = await evaluateSegmentsForPrincipal(principalId, affected)
  if (busy.length > 0) await deferBusySegments(principalId, busy)
  return { added, removed, deferred: busy }
}

/**
 * Hand a person's busy segments to the job queue. Each deferral is its own
 * job: a dedupe key would stay spent after the first job finished and swallow
 * every later one. Called outside any transaction, so the row is committed
 * and the worker is told at once.
 */
async function deferBusySegments(principalId: PrincipalId, busy: SegmentId[]): Promise<void> {
  try {
    await enqueueJob({
      queue: SEGMENT_PERSON_EVALUATION_QUEUE,
      payload: { principalId, segmentIds: busy },
      maxAttempts: SEGMENT_PERSON_EVALUATION_ATTEMPTS,
    })
    log.info(
      { principal_id: principalId, segment_ids: busy },
      'segments busy; person re-evaluation handed to a job'
    )
  } catch (err) {
    log.error(
      { err, principal_id: principalId, segment_ids: busy },
      'segments busy and the re-evaluation job could not be queued; person left to the next scheduled evaluation'
    )
  }
}
