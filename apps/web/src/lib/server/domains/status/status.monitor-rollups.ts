/**
 * Monitor check counts in the database: the prober's flush and the
 * retention that rolls hours into days.
 *
 * **Flush** (`writeFlushBatch`). One transaction per workspace and source:
 *
 * 1. The source's claim row is locked. Its epoch must be the batch's, so a
 *    stale owner writes nothing. A batch sent again (`retry`: its first
 *    reply was lost, so it may have been written) is skipped when
 *    `flushed_through` already covers its `through`, so it is never counted
 *    twice. A first send is never skipped: it cannot have been written, and
 *    another process's clock may run ahead of this one's.
 * 2. Rollups merge additively into `(component, source, hour)` rows.
 * 3. Failed checks are appended, and each monitor keeps its last
 *    `FAILURES_KEPT`.
 * 4. The source's row per monitor gets the last check's time, latency and
 *    error.
 * 5. `flushed_through` advances to the batch's `through`, or just past what
 *    it was, whichever is later, so a retry of this batch is always skipped.
 *
 * Once written, the last checks' certificates are judged against their
 * monitors' expiry warnings (status.monitor-certificate.ts), each in its own
 * transaction.
 *
 * Locks, in the order of `status.monitor.ts`: the claim row, then the
 * batch's components (key share, in id order, against deletion), then the
 * source rows.
 *
 * Monitors deleted since their checks ran are left out.
 *
 * **Retention** (`runMonitorRetention`). Hourly rows older than
 * `HOURLY_KEEP_DAYS` (whole UTC days) are moved into daily rows in one
 * statement, so a crash never loses or double counts them; daily rows older
 * than `DAILY_KEEP_DAYS` are deleted; failed checks are trimmed per monitor.
 *
 * The latency histogram merges element by element, padding the shorter
 * array, so rows written with fewer buckets still merge.
 */
import type { StatusComponentId } from '@quackback/ids'
import {
  and,
  asc,
  db,
  eq,
  gt,
  inArray,
  lte,
  sql,
  statusComponents,
  statusMonitorFailures,
  statusMonitorProberClaims,
  statusMonitorRollups,
  statusMonitorSourceState,
  type Transaction,
} from '@/lib/server/db'
import type { SQL } from 'drizzle-orm'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { componentReadFilter } from '@/lib/server/policy/status'
import { FAILURES_KEPT, type FlushBatch } from './prober/prober-rollups'
import { recordCertificateWarnings } from './status.monitor-certificate'

export const HOURLY_KEEP_DAYS = 90
export const DAILY_KEEP_DAYS = 365

export type FlushResult = 'written' | 'already_flushed' | 'stale_epoch'

const r = statusMonitorRollups

/** Element-wise sum of two int arrays, the shorter padded with zeros. */
function sumArrays(a: SQL, b: SQL): SQL {
  return sql`(SELECT coalesce(array_agg(coalesce(x, 0) + coalesce(y, 0) ORDER BY n), '{}')::int[]
    FROM unnest(${a}, ${b}) WITH ORDINALITY AS u(x, y, n))`
}

const additiveMerge = {
  checks: sql`${r.checks} + excluded.checks`,
  failures: sql`${r.failures} + excluded.failures`,
  latencyCount: sql`${r.latencyCount} + excluded.latency_count`,
  latencySumMs: sql`${r.latencySumMs} + excluded.latency_sum_ms`,
  latencyMaxMs: sql`GREATEST(${r.latencyMaxMs}, excluded.latency_max_ms)`,
  latencyBuckets: sumArrays(sql`${r.latencyBuckets}`, sql`excluded.latency_buckets`),
}

/** Write one sealed batch for `sourceId` in the workspace the caller's scope is open on. */
export async function writeFlushBatch(
  sourceId: string,
  batch: FlushBatch,
  { retry = false }: { retry?: boolean } = {}
): Promise<FlushResult> {
  const result = await writeBatch(sourceId, batch, retry)
  if (result === 'written') await recordCertificateWarnings(batch.lastChecks)
  return result
}

async function writeBatch(
  sourceId: string,
  batch: FlushBatch,
  retry: boolean
): Promise<FlushResult> {
  return db.transaction(async (tx) => {
    const claims = statusMonitorProberClaims
    const [claim] = await tx
      .select({ epoch: claims.proberEpoch, flushedThrough: claims.flushedThrough })
      .from(claims)
      .where(eq(claims.sourceId, sourceId))
      .for('update')
    if (!claim || claim.epoch !== batch.epoch) return 'stale_epoch'
    if (
      retry &&
      claim.flushedThrough &&
      claim.flushedThrough.getTime() >= batch.through.getTime()
    ) {
      return 'already_flushed'
    }

    const live = await liveComponents(tx, batch)
    // A check counts for a monitor that still exists, and, once it is
    // paused, only from before the pause: a prober that had not yet read the
    // pause may have checked it since.
    const counts = (componentId: string, at: Date) => {
      if (!live.has(componentId)) return false
      const pausedAt = live.get(componentId)
      return !pausedAt || at.getTime() < pausedAt.getTime()
    }
    const rollups = batch.rollups.filter((row) => counts(row.componentId, row.bucketStart))
    if (rollups.length > 0) {
      await tx
        .insert(r)
        .values(
          rollups.map(({ componentId, bucketStart, counts }) => ({
            componentId,
            sourceId,
            granularity: 'hour' as const,
            bucketStart,
            ...counts,
          }))
        )
        .onConflictDoUpdate({
          target: [r.componentId, r.sourceId, r.granularity, r.bucketStart],
          set: additiveMerge,
        })
    }

    const failures = batch.failures.filter((f) => counts(f.componentId, f.checkedAt))
    if (failures.length > 0) {
      await tx.insert(statusMonitorFailures).values(
        failures.map((f) => ({
          componentId: f.componentId,
          sourceId,
          checkedAt: f.checkedAt,
          rootCause: f.rootCause,
          statusCode: f.statusCode,
          latencyMs: Math.round(f.latencyMs),
          sample: f.sample,
        }))
      )
      await trimFailures(tx, [...new Set(failures.map((f) => f.componentId))])
    }

    const s = statusMonitorSourceState
    const lastChecks = batch.lastChecks.filter((last) => counts(last.componentId, last.checkedAt))
    if (lastChecks.length > 0) {
      await tx
        .insert(s)
        .values(
          lastChecks.map((last) => ({
            componentId: last.componentId,
            sourceId,
            lastCheckedAt: last.checkedAt,
            lastLatencyMs: last.latencyMs,
            lastError: last.error,
          }))
        )
        .onConflictDoUpdate({
          target: [s.componentId, s.sourceId],
          set: {
            lastCheckedAt: sql`excluded.last_checked_at`,
            lastLatencyMs: sql`excluded.last_latency_ms`,
            lastError: sql`excluded.last_error`,
          },
          setWhere: sql`${s.lastCheckedAt} IS NULL OR ${s.lastCheckedAt} <= excluded.last_checked_at`,
        })
    }

    await tx
      .update(claims)
      .set({
        flushedThrough: sql`GREATEST(${batch.through.toISOString()}::timestamptz,
          ${claims.flushedThrough} + interval '1 millisecond')`,
        updatedAt: sql`now()`,
      })
      .where(eq(claims.sourceId, sourceId))
    return 'written'
  })
}

/**
 * The batch's monitors that still exist (not deleted), with when each was
 * paused, held against deletion until commit.
 */
async function liveComponents(
  tx: Transaction,
  batch: FlushBatch
): Promise<Map<string, Date | null>> {
  const ids = [
    ...new Set<StatusComponentId>([
      ...batch.rollups.map((row) => row.componentId),
      ...batch.lastChecks.map((row) => row.componentId),
    ]),
  ]
  if (ids.length === 0) return new Map()
  const rows = await tx
    .select({ id: statusComponents.id, pausedAt: statusComponents.pausedAt })
    .from(statusComponents)
    .where(and(inArray(statusComponents.id, ids), componentReadFilter('team')))
    .orderBy(asc(statusComponents.id))
    .for('key share')
  return new Map(rows.map((row) => [row.id as string, row.pausedAt]))
}

/** Keep each monitor's last `FAILURES_KEPT` failed checks; all monitors when `componentIds` is omitted. */
async function trimFailures(
  tx: Transaction | typeof db,
  componentIds?: StatusComponentId[]
): Promise<number> {
  const f = statusMonitorFailures
  const ranked = tx
    .select({
      id: f.id,
      rank: sql<number>`row_number() OVER (PARTITION BY ${f.componentId}
        ORDER BY ${f.checkedAt} DESC, ${f.id} DESC)`.as('rank'),
    })
    .from(f)
    .where(componentIds ? inArray(f.componentId, componentIds) : undefined)
    .as('ranked')
  const old = tx.select({ id: ranked.id }).from(ranked).where(gt(ranked.rank, FAILURES_KEPT))
  const deleted = await tx.delete(f).where(inArray(f.id, old)).returning({ id: f.id })
  return deleted.length
}

const utcDay = (column: SQL) =>
  sql`(date_trunc('day', ${column} AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`

/**
 * One retention pass at `now`: hours older than `HOURLY_KEEP_DAYS` (whole UTC
 * days) into days, days older than `DAILY_KEEP_DAYS` deleted, failed checks
 * trimmed.
 */
export async function runMonitorRetention(
  now: Date = new Date()
): Promise<{ rolledHours: number; deletedDays: number; trimmedFailures: number }> {
  const hourCutoff = new Date(
    Math.floor(now.getTime() / 86_400_000) * 86_400_000 - HOURLY_KEEP_DAYS * 86_400_000
  )
  const dayCutoff = new Date(now.getTime() - DAILY_KEEP_DAYS * 86_400_000)
  return db.transaction(async (tx) => {
    const rolled = await tx.execute(sql`
      WITH moved AS (
        DELETE FROM status_monitor_rollups
        WHERE granularity = 'hour' AND bucket_start < ${hourCutoff.toISOString()}::timestamptz
        RETURNING *
      ),
      histogram AS (
        SELECT component_id, source_id, day, array_agg(total ORDER BY n)::int[] AS buckets
        FROM (
          SELECT m.component_id, m.source_id, ${utcDay(sql`m.bucket_start`)} AS day, u.n,
            sum(u.v)::int AS total
          FROM moved m CROSS JOIN LATERAL unnest(m.latency_buckets) WITH ORDINALITY AS u(v, n)
          GROUP BY 1, 2, 3, 4
        ) per_bucket
        GROUP BY 1, 2, 3
      ),
      per_day AS (
        SELECT component_id, source_id, ${utcDay(sql`bucket_start`)} AS day,
          sum(checks)::int AS checks, sum(failures)::int AS failures,
          sum(latency_count)::int AS latency_count, sum(latency_sum_ms)::bigint AS latency_sum_ms,
          max(latency_max_ms)::int AS latency_max_ms, count(*) AS hours
        FROM moved GROUP BY 1, 2, 3
      ),
      merged AS (
        INSERT INTO status_monitor_rollups AS r (component_id, source_id, granularity, bucket_start,
          checks, failures, latency_count, latency_sum_ms, latency_max_ms, latency_buckets)
        SELECT d.component_id, d.source_id, 'day', d.day, d.checks, d.failures, d.latency_count,
          d.latency_sum_ms, d.latency_max_ms, coalesce(h.buckets, '{}')
        FROM per_day d
        LEFT JOIN histogram h USING (component_id, source_id, day)
        ON CONFLICT (component_id, source_id, granularity, bucket_start) DO UPDATE SET
          checks = r.checks + excluded.checks,
          failures = r.failures + excluded.failures,
          latency_count = r.latency_count + excluded.latency_count,
          latency_sum_ms = r.latency_sum_ms + excluded.latency_sum_ms,
          latency_max_ms = GREATEST(r.latency_max_ms, excluded.latency_max_ms),
          latency_buckets = ${sumArrays(sql`r.latency_buckets`, sql`excluded.latency_buckets`)}
        RETURNING 1
      )
      SELECT coalesce((SELECT sum(hours) FROM per_day), 0)::int AS hours,
        (SELECT count(*) FROM merged)::int AS days
    `)
    const [counts] = getExecuteRows<{ hours: number }>(rolled)
    const deleted = await tx
      .delete(r)
      .where(and(eq(r.granularity, 'day'), lte(r.bucketStart, dayCutoff)))
      .returning({ componentId: r.componentId })
    const trimmedFailures = await trimFailures(tx)
    return { rolledHours: counts?.hours ?? 0, deletedDays: deleted.length, trimmedFailures }
  })
}

/**
 * When this workspace next has retention work, or null when it has no
 * rollups (so no monitors that ever ran): the moment its oldest hourly day
 * leaves the hourly window, or its oldest daily row passes a year.
 */
export async function nextMonitorRetentionAt(): Promise<Date | null> {
  const rows = getExecuteRows<{ due_at: Date | string | null }>(
    await db.execute(sql`
      SELECT LEAST(
        (SELECT ${utcDay(sql`min(bucket_start)`)} FROM status_monitor_rollups
          WHERE granularity = 'hour') + make_interval(days => ${HOURLY_KEEP_DAYS + 1}),
        (SELECT min(bucket_start) FROM status_monitor_rollups
          WHERE granularity = 'day') + make_interval(days => ${DAILY_KEEP_DAYS})
      ) AS due_at
    `)
  )
  const value = rows[0]?.due_at ?? null
  return value === null ? null : value instanceof Date ? value : new Date(value)
}
