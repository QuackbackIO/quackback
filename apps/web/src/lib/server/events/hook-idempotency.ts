/**
 * Hook delivery idempotency.
 *
 * A hook can run again if the worker dies between its side effect (HTTP
 * POST, model call, DB write) and the queue acknowledgement.
 *
 * This module records an outcome-aware lease for each (jobId, hookType).
 * Stale processing leases are reclaimable after a worker crash; completed
 * and terminal-failure rows remain durable dedupe records. Handlers call
 * `claimHookDelivery(jobId, hookType)` before any side effect; if the
 * row was already there, the function returns false.
 *
 * The race is "first writer wins": the upsert is atomic in PG, so if
 * two workers ever process the same jobId in parallel (split-brain
 * during failover, e.g.) only one will succeed.
 */

import { db, hookDeliveries, eq, sql } from '@/lib/server/db'

/** How long a 'processing' claim is held before another attempt may take it. */
export const DEFAULT_CLAIM_STALE_MS = 5 * 60_000

/**
 * Try to claim a hook delivery for a job. Returns true on first call
 * for a given jobId, and when an earlier 'processing' claim is older than
 * `staleAfterMs`; false otherwise (already processed or being processed).
 *
 * Falsy/empty jobIds short-circuit to true so callers without a stable
 * job ID (e.g. unit tests, ad-hoc dispatches) keep their old behaviour.
 */
export async function claimHookDelivery(
  jobId: string | undefined,
  hookType: string,
  staleAfterMs: number = DEFAULT_CLAIM_STALE_MS
): Promise<boolean> {
  if (!jobId) return true

  const staleSecs = Math.max(0, staleAfterMs) / 1000
  const result = await db.execute<{ job_id: string }>(sql`
    INSERT INTO hook_deliveries (job_id, hook_type, outcome, processed_at)
    VALUES (${jobId}, ${hookType}, 'processing', now())
    ON CONFLICT (job_id) DO UPDATE
      SET hook_type = excluded.hook_type,
          outcome = 'processing',
          processed_at = now()
      WHERE hook_deliveries.outcome = 'processing'
        AND hook_deliveries.processed_at < now() - make_interval(secs => ${staleSecs})
    RETURNING job_id
  `)

  return Array.from(result as Iterable<{ job_id: string }>).length > 0
}

export interface HookDeliveryReceipt {
  outcome: string
  /** Age of the row by the database clock, so app clock skew cannot move it. */
  ageMs: number
}

/** The recorded outcome of an earlier attempt, if any. */
export async function hookDeliveryReceipt(jobId: string): Promise<HookDeliveryReceipt | undefined> {
  const [row] = await db
    .select({
      outcome: hookDeliveries.outcome,
      ageMs: sql<number>`(extract(epoch from now() - ${hookDeliveries.processedAt}) * 1000)::float8`,
    })
    .from(hookDeliveries)
    .where(eq(hookDeliveries.jobId, jobId))
    .limit(1)
  return row ? { outcome: row.outcome, ageMs: Number(row.ageMs) } : undefined
}

export async function completeHookDelivery(jobId: string | undefined): Promise<void> {
  if (!jobId) return
  await db
    .update(hookDeliveries)
    .set({ outcome: 'completed', processedAt: new Date() })
    .where(eq(hookDeliveries.jobId, jobId))
}

export async function failHookDelivery(jobId: string | undefined): Promise<void> {
  if (!jobId) return
  await db
    .update(hookDeliveries)
    .set({ outcome: 'failed', processedAt: new Date() })
    .where(eq(hookDeliveries.jobId, jobId))
}

/** Release a claim after a retryable failure so the queue's next
 * attempt performs the delivery. Terminal failures and successes keep the
 * row, preserving deduplication for replays and worker crashes. */
export async function releaseHookDelivery(jobId: string | undefined): Promise<void> {
  if (!jobId) return
  await db.delete(hookDeliveries).where(eq(hookDeliveries.jobId, jobId))
}
