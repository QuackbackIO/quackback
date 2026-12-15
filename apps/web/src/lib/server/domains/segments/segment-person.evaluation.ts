/**
 * Re-evaluating dynamic segments for one person after their details changed.
 * The rules, the audience guards and the lock are the full evaluator's
 * (`segment.evaluation.ts`); only the scope is narrower.
 */
import {
  db,
  eq,
  and,
  inArray,
  isNull,
  sql,
  segments,
  userSegments,
  type SegmentRules,
} from '@/lib/server/db'
import { fromUuid, toUuid, type PrincipalId, type SegmentId } from '@quackback/ids'
import { forgetRequestSegmentIds } from '@/lib/server/auth/request-session'
import { enqueueJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { getSegment } from './segment.service'
import { segmentSyncLockKey, segmentSyncLockName } from './segment-sync-lock'
import {
  audienceFromSql,
  audienceWhereSql,
  resolveMatchingPrincipals,
  rulesConditionSql,
} from './segment.evaluation'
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
  return sql`hashtextextended(${segmentPersonLockName(segmentId, principalId)}, 0)`
}

/** The text that lock key is hashed from. */
function segmentPersonLockName(segmentId: SegmentId, principalId: PrincipalId): string {
  return `segment-person-sync:${segmentId}:${principalId}`
}

/** Segments evaluated in one transaction; more than this go in further ones. */
const BATCH_SIZE = 100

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

/**
 * What kind of error it was, and nothing else: a database error's message can
 * quote the person's attribute value, and its query holds the rule's values.
 */
function errorKind(err: unknown): { error_name: string; error_code?: string } {
  const e = err as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null
  const code = e?.cause?.code ?? e?.code
  return {
    error_name: typeof e?.name === 'string' ? e.name : 'Error',
    ...(typeof code === 'string' ? { error_code: code } : {}),
  }
}

/** A dynamic segment as read before a run: its rules, and the row version they came from. */
interface Candidate {
  id: SegmentId
  name: string
  rules: unknown
  /** The row's `xmin`: any later write to the row changes it. */
  version: string
}

/** Built per call: tests that mock the schema whole import this file without `segments`. */
function candidateColumns() {
  return {
    id: segments.id,
    name: segments.name,
    rules: segments.rules,
    version: sql<string>`${segments}.xmin::text`,
  }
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
 * Re-evaluate one segment for one person in its own short transaction: the
 * slow path, taken only for segments whose batch failed (`evaluateBatch`).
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
 * A query for the ids (raw UUIDs, column `id`) of the given segments that one
 * person matches: the same conditions and audience guards as
 * `resolveMatchingPrincipals`, for many segments in one statement. A person
 * outside the audience matches none.
 */
function matchedSegmentsSql(
  principalId: PrincipalId,
  segmentRules: ReadonlyArray<{ id: SegmentId; rules: SegmentRules }>
): ReturnType<typeof sql> {
  const perSegment = segmentRules.map(
    ({ id, rules }) => sql`(${toUuid(id)}::uuid, (${rulesConditionSql(rules) ?? sql`FALSE`}))`
  )
  return sql`
    SELECT m.id
    ${audienceFromSql()}
    CROSS JOIN LATERAL (VALUES ${sql.join(perSegment, sql`, `)}) AS m(id, matches)
    ${audienceWhereSql()}
      AND p.id = ${toUuid(principalId)}
      AND m.matches
  `
}

/**
 * Re-evaluate a batch of segments for one person in one transaction of two
 * statements, whatever the number of segments.
 *
 * The first statement takes, per segment, the two try-locks `evaluateSegment`
 * takes. The second runs under them, so it reads after any full evaluation
 * that held a segment has committed: it row-locks the segments, matches the
 * person against every rule set at once, and adds or removes their dynamic
 * rows, leaving rows of other sources alone.
 *
 * The rules were read before the transaction. A segment whose row changed
 * since (its `xmin` moved) or is being changed (another writer holds the row,
 * so `SKIP LOCKED` passes over it) is left alone and reported busy, and the
 * next try reads its rules again. One that is gone or no longer dynamic is
 * dropped. Throws when the statement fails, as one rule that cannot be
 * evaluated for this person makes it: the caller then takes the segments one
 * at a time.
 */
async function evaluateBatch(
  principalId: PrincipalId,
  batch: ReadonlyArray<Candidate & { rules: SegmentRules }>
): Promise<SegmentsEvaluationResult> {
  const result: SegmentsEvaluationResult = { added: [], removed: [], busy: [] }
  const person = toUuid(principalId)
  await db.transaction(async (tx) => {
    const keys = batch.map(
      (c) =>
        sql`(${c.id}, ${segmentSyncLockName(c.id)}, ${segmentPersonLockName(c.id, principalId)})`
    )
    const locks = (await tx.execute(sql`
      SELECT k.id,
             set_config('lock_timeout', ${`${ROW_WAIT_MS}ms`}, true),
             pg_try_advisory_xact_lock_shared(hashtextextended(k.segment_key, 0)) AS segment,
             pg_try_advisory_xact_lock(hashtextextended(k.person_key, 0)) AS person
      FROM (VALUES ${sql.join(keys, sql`, `)}) AS k(id, segment_key, person_key)
    `)) as unknown as Array<{ id: SegmentId; segment: boolean; person: boolean }>
    const lockedIds = new Set(locks.filter((l) => l.segment && l.person).map((l) => l.id))
    const locked = batch.filter((c) => lockedIds.has(c.id))
    for (const c of batch) if (!lockedIds.has(c.id)) result.busy.push(c.id)
    if (locked.length === 0) return

    const wanted = locked.map((c) => sql`(${toUuid(c.id)}::uuid, ${c.version})`)
    const rows = (await tx.execute(sql`
      WITH wanted(id, version) AS (VALUES ${sql.join(wanted, sql`, `)}),
      current AS (
        SELECT s.id
        FROM segments s
        INNER JOIN wanted w ON w.id = s.id AND w.version = s.xmin::text
        WHERE s.type = 'dynamic' AND s.deleted_at IS NULL
        FOR SHARE OF s SKIP LOCKED
      ),
      matched AS (${matchedSegmentsSql(principalId, locked)}),
      added AS (
        INSERT INTO user_segments (principal_id, segment_id, added_by)
        SELECT ${person}::uuid, c.id, 'dynamic'
        FROM current c
        WHERE c.id IN (SELECT id FROM matched)
        ON CONFLICT DO NOTHING
        RETURNING segment_id
      ),
      removed AS (
        DELETE FROM user_segments us
        USING current c
        WHERE us.segment_id = c.id
          AND us.principal_id = ${person}::uuid
          AND us.added_by = 'dynamic'
          AND c.id NOT IN (SELECT id FROM matched)
        RETURNING us.segment_id
      )
      SELECT w.id,
             w.id IN (SELECT id FROM current) AS evaluated,
             EXISTS (
               SELECT 1 FROM segments s
               WHERE s.id = w.id AND s.type = 'dynamic' AND s.deleted_at IS NULL
             ) AS live,
             w.id IN (SELECT segment_id FROM added) AS added,
             w.id IN (SELECT segment_id FROM removed) AS removed
      FROM wanted w
    `)) as unknown as Array<{
      id: string
      evaluated: boolean
      live: boolean
      added: boolean
      removed: boolean
    }>

    const names = new Map(locked.map((c) => [c.id, c.name]))
    for (const row of rows) {
      const segmentId = fromUuid('segment', row.id) as SegmentId
      if (!row.evaluated) {
        if (row.live) result.busy.push(segmentId)
        continue
      }
      if (!row.added && !row.removed) continue
      const { notifyUserSyncIntegrations } =
        await import('@/lib/server/integrations/user-sync-notify')
      await notifyUserSyncIntegrations(
        names.get(segmentId) ?? '',
        row.added ? [principalId] : [],
        row.added ? [] : [principalId],
        { executor: tx, segmentId }
      )
      ;(row.added ? result.added : result.removed).push(segmentId)
    }
  })
  return result
}

/**
 * Re-evaluate the given segments, as read by the caller, for one person.
 * Segments go through `evaluateBatch`; when a batch fails, its segments are
 * taken one at a time instead, so one that cannot be evaluated is logged and
 * the rest still settle. A busy segment is reported back.
 */
async function evaluateCandidates(
  principalId: PrincipalId,
  candidates: readonly Candidate[]
): Promise<SegmentsEvaluationResult> {
  const result: SegmentsEvaluationResult = { added: [], removed: [], busy: [] }
  const ready: Array<Candidate & { rules: SegmentRules }> = []
  for (const candidate of candidates) {
    if (candidate.rules === null) continue
    if (!isWellFormedRules(candidate.rules)) warnMalformedRules(candidate.id)
    else if (candidate.rules.conditions.length > 0) {
      ready.push({ ...candidate, rules: candidate.rules })
    }
  }
  for (let i = 0; i < ready.length; i += BATCH_SIZE) {
    const batch = ready.slice(i, i + BATCH_SIZE)
    let outcome: SegmentsEvaluationResult
    try {
      outcome = await evaluateBatch(principalId, batch)
    } catch (err) {
      // Said once per batch: from here this person's write pays for each
      // segment on its own, and the line for the segment at fault (if one
      // is) does not say what that cost the others.
      log.warn(
        { ...errorKind(err), principal_id: principalId, segments: batch.length },
        'segments for person could not be evaluated together; evaluating one at a time'
      )
      outcome = await evaluateOneByOne(
        principalId,
        batch.map((c) => c.id)
      )
    }
    result.added.push(...outcome.added)
    result.removed.push(...outcome.removed)
    result.busy.push(...outcome.busy)
  }
  if (result.added.length || result.removed.length) forgetRequestSegmentIds()
  return result
}

/** Each segment in its own transaction: one that fails is logged and the rest still run. */
async function evaluateOneByOne(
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
        { ...errorKind(err), segment_id: segmentId, principal_id: principalId },
        'segment evaluation for person failed'
      )
    }
  }
  return result
}

/**
 * Re-evaluate the given segments for one person. Reads their rules now, so a
 * retry sees an edit made since the last try. A busy segment is reported back.
 */
export async function evaluateSegmentsForPrincipal(
  principalId: PrincipalId,
  segmentIds: readonly SegmentId[]
): Promise<SegmentsEvaluationResult> {
  if (segmentIds.length === 0) return { added: [], removed: [], busy: [] }
  const candidates = await db
    .select(candidateColumns())
    .from(segments)
    .where(
      and(
        inArray(segments.id, [...segmentIds]),
        eq(segments.type, 'dynamic'),
        isNull(segments.deletedAt)
      )
    )
  return evaluateCandidates(principalId, candidates as Candidate[])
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

  // Read before any transaction opens. The run proves under its row lock that
  // each segment's row is still the version read here (`evaluateBatch`).
  const candidates = (await db
    .select(candidateColumns())
    .from(segments)
    .where(and(eq(segments.type, 'dynamic'), isNull(segments.deletedAt)))) as Candidate[]
  const affected: Candidate[] = []
  for (const candidate of candidates) {
    try {
      // Malformed rules read no field, so say so here; they are not evaluated.
      if (candidate.rules !== null && !isWellFormedRules(candidate.rules)) {
        warnMalformedRules(candidate.id)
      } else if (segmentReadsChangedField(candidate.rules as SegmentRules | null, changed)) {
        affected.push(candidate)
      }
    } catch (err) {
      log.error(
        { ...errorKind(err), segment_id: candidate.id, principal_id: principalId },
        'segment evaluation for person failed'
      )
    }
  }

  const { added, removed, busy } = await evaluateCandidates(principalId, affected)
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
      { ...errorKind(err), principal_id: principalId, segment_ids: busy },
      'segments busy and the re-evaluation job could not be queued; person left to the next scheduled evaluation'
    )
  }
}
