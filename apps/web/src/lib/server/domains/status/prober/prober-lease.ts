/**
 * Shard leases for the prober, and the per-workspace epoch fence.
 *
 * Each source's monitors are split into `shard_count` shards (one today, set
 * on the source row so replicas never disagree during a rollout). A prober
 * owns a shard by lease:
 *
 * - **Claim** takes every shard of its source whose lease is free or has
 *   lapsed, timed by the database's `now()`, never the process clock. Each
 *   claim takes the next epoch for the source (the largest epoch of any of
 *   its shards, plus one, under the source row's lock), so epochs only grow,
 *   whatever the shard count was before.
 * - **Renew** extends every shard the owner still holds in one UPDATE, matched
 *   on the lease token. A shard missing from the result is lost.
 * - **Release** clears the owner, so a successor claims at once instead of
 *   waiting out the lease.
 *
 * The lease alone does not stop a stale owner from writing: a process that
 * stalled through its lease and wakes up still believes it owns the shard.
 * So a new owner stamps its epoch into each workspace's
 * `status_monitor_prober_claims` row before it probes that workspace, and
 * every verdict and flush transaction compares it (`recordSourceVerdict`).
 * The stamp waits for a verdict transaction that holds the row, so an old
 * owner's in-flight write finishes before the new owner starts.
 *
 * This module holds the store for a database that keeps its own leases (a
 * single-database deployment). A pooled deployment keeps leases in the
 * registry database behind the same `ProberLeaseStore` interface
 * (`prober-registry.ts`).
 */
import { randomUUID } from 'node:crypto'
import {
  and,
  db,
  eq,
  gt,
  inArray,
  isNull,
  lte,
  or,
  sql,
  statusMonitorLeases,
  statusMonitorProberClaims,
  statusMonitorSources,
  type Transaction,
} from '@/lib/server/db'
import { shardForWorkspace } from './prober-schedule'

/** How long a claim or renewal holds a shard. */
export const LEASE_TTL_MS = 30_000
/** How often an owner renews. */
export const LEASE_RENEW_MS = 10_000
/** An owner stops probing this long before its lease would lapse. */
export const LEASE_SAFETY_MS = 5_000

export interface LeaseGrant {
  shard: number
  epoch: number
  token: string
}

export interface ClaimResult {
  /** The source's shard count, 0 when the source is missing, disabled or not a probe source. */
  shardCount: number
  /** The shards this call claimed. */
  grants: LeaseGrant[]
}

export interface ProberLeaseStore {
  /** Claim every free or lapsed shard of `sourceId` for `owner`. */
  claim(sourceId: string, owner: string): Promise<ClaimResult>
  /** Extend the shards `owner` still holds; returns them. A shard left out is lost. */
  renew(sourceId: string, owner: string, grants: readonly LeaseGrant[]): Promise<LeaseGrant[]>
  /** Give the shards up so a successor can claim them at once. */
  release(sourceId: string, owner: string, grants: readonly LeaseGrant[]): Promise<void>
  /** Sources with at least one live lease. */
  liveSourceIds(): Promise<Set<string>>
  /**
   * The grants among `grants` whose shard still carries that lease token for
   * `sourceId`, each with the stored epoch and whether its lease is live.
   * Reads only. The HTTP interface checks a remote prober's grants with it,
   * so a request can never name an epoch or shard it was not given.
   */
  held(sourceId: string, grants: readonly LeaseGrant[]): Promise<HeldGrant[]>
}

export interface HeldGrant extends LeaseGrant {
  live: boolean
}

const ttl = (ttlMs: number) => sql`now() + ${ttlMs} * interval '1 millisecond'`

/**
 * Stamp `epoch` into this database's claim row for `sourceId`, unless a newer
 * owner has stamped a later one. Runs on the caller's transaction.
 */
export async function stampProberClaim(
  tx: Transaction,
  sourceId: string,
  epoch: number
): Promise<'stamped' | 'newer_owner'> {
  const claims = statusMonitorProberClaims
  const current = async () => {
    const [row] = await tx
      .select({ epoch: claims.proberEpoch })
      .from(claims)
      .where(eq(claims.sourceId, sourceId))
    return row?.epoch ?? null
  }
  // Already stamped (at claim, or by an earlier load): a read, no row lock,
  // so reloading a workspace never queues behind its verdict writes.
  const before = await current()
  if (before === epoch) return 'stamped'
  if (before !== null && before > epoch) return 'newer_owner'
  const stamped = await tx
    .insert(claims)
    .values({ sourceId, proberEpoch: epoch })
    .onConflictDoUpdate({
      target: claims.sourceId,
      set: { proberEpoch: epoch, updatedAt: sql`now()` },
      setWhere: sql`${claims.proberEpoch} < ${epoch}`,
    })
    .returning({ epoch: claims.proberEpoch })
  if (stamped.length > 0) return 'stamped'
  // Another owner stamped between the read and the write.
  return (await current()) === epoch ? 'stamped' : 'newer_owner'
}

export interface DatabaseLeaseStoreOptions {
  ttlMs?: number
  /**
   * The workspace whose claim row lives in this same database. When set, a
   * claim stamps that workspace's row in its own transaction, so there is no
   * moment where the lease is held and the fence still names the old owner.
   */
  stampWorkspaceKey?: string
}

/** Leases kept in the database `db` points at: `status_monitor_leases`. */
export function createDatabaseLeaseStore(
  options: DatabaseLeaseStoreOptions = {}
): ProberLeaseStore {
  const ttlMs = options.ttlMs ?? LEASE_TTL_MS
  const leases = statusMonitorLeases

  return {
    async claim(sourceId, owner) {
      return db.transaction(async (tx) => {
        const [source] = await tx
          .select({
            shardCount: statusMonitorSources.shardCount,
            enabled: statusMonitorSources.enabled,
            kind: statusMonitorSources.kind,
          })
          .from(statusMonitorSources)
          .where(eq(statusMonitorSources.id, sourceId))
          .for('update')
        if (!source || !source.enabled || source.kind !== 'probe' || source.shardCount < 1) {
          return { shardCount: 0, grants: [] }
        }
        const shardCount = source.shardCount
        await tx
          .insert(leases)
          .values(Array.from({ length: shardCount }, (_, shard) => ({ sourceId, shard })))
          .onConflictDoNothing()

        const grants: LeaseGrant[] = []
        for (let shard = 0; shard < shardCount; shard++) {
          const token = randomUUID()
          const [row] = await tx
            .update(leases)
            .set({
              owner,
              leaseToken: token,
              lockedUntil: ttl(ttlMs),
              epoch: sql`(SELECT coalesce(max(l.epoch), 0) + 1 FROM ${leases} l
                WHERE l.source_id = ${sourceId})`,
            })
            .where(
              and(
                eq(leases.sourceId, sourceId),
                eq(leases.shard, shard),
                or(isNull(leases.lockedUntil), lte(leases.lockedUntil, sql`now()`))
              )
            )
            .returning({ epoch: leases.epoch })
          if (row) grants.push({ shard, epoch: row.epoch, token })
        }

        if (options.stampWorkspaceKey !== undefined) {
          const shard = shardForWorkspace(options.stampWorkspaceKey, shardCount)
          const grant = grants.find((g) => g.shard === shard)
          if (grant) await stampProberClaim(tx, sourceId, grant.epoch)
        }
        return { shardCount, grants }
      })
    },

    async renew(sourceId, owner, grants) {
      if (grants.length === 0) return []
      const tokens = grants.map((g) => g.token)
      const rows = await db.transaction((tx) =>
        tx
          .update(leases)
          .set({ lockedUntil: ttl(ttlMs) })
          .where(
            and(
              eq(leases.sourceId, sourceId),
              eq(leases.owner, owner),
              inArray(leases.leaseToken, tokens),
              gt(leases.lockedUntil, sql`now()`)
            )
          )
          .returning({ shard: leases.shard, token: leases.leaseToken })
      )
      const held = new Set(rows.map((r) => `${r.shard}:${r.token}`))
      return grants.filter((g) => held.has(`${g.shard}:${g.token}`))
    },

    async release(sourceId, owner, grants) {
      if (grants.length === 0) return
      await db.transaction((tx) =>
        tx
          .update(leases)
          .set({ owner: null, leaseToken: null, lockedUntil: null })
          .where(
            and(
              eq(leases.sourceId, sourceId),
              eq(leases.owner, owner),
              inArray(
                leases.leaseToken,
                grants.map((g) => g.token)
              )
            )
          )
      )
    },

    async liveSourceIds() {
      const rows = await db
        .selectDistinct({ sourceId: leases.sourceId })
        .from(leases)
        .where(gt(leases.lockedUntil, sql`now()`))
      return new Set(rows.map((r) => r.sourceId))
    },

    async held(sourceId, grants) {
      if (grants.length === 0) return []
      const rows = await db
        .select({
          shard: leases.shard,
          token: leases.leaseToken,
          epoch: leases.epoch,
          live: sql<boolean>`coalesce(${leases.lockedUntil} > now(), false)`,
        })
        .from(leases)
        .where(
          and(
            eq(leases.sourceId, sourceId),
            inArray(
              leases.leaseToken,
              grants.map((g) => g.token)
            )
          )
        )
      return matchHeld(grants, rows)
    },
  }
}

/** The grants whose shard and token match a stored lease row, with the row's epoch. */
export function matchHeld(
  grants: readonly LeaseGrant[],
  rows: ReadonlyArray<{
    shard: number
    token: string | null
    epoch: number | string
    live: boolean
  }>
): HeldGrant[] {
  const out: HeldGrant[] = []
  for (const grant of grants) {
    const row = rows.find((r) => r.shard === grant.shard && r.token === grant.token)
    if (row)
      out.push({ shard: row.shard, token: grant.token, epoch: Number(row.epoch), live: row.live })
  }
  return out
}
