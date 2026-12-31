/**
 * The prober's state in the registry database, for a pooled deployment.
 *
 * ## The problem
 *
 * A single-database install keeps its sources, shard leases and epochs in the
 * app database (`prober-lease.ts`, `status.monitor-sources.ts`). A pooled
 * deployment has one database per workspace, so a lease kept there would be a
 * lease per workspace: no fleet-wide owner, and a renew in every monitored
 * workspace's database every 10 s. Finding the workspaces worth checking
 * would mean opening every database to ask.
 *
 * ## What lives here
 *
 * Four tables (six with fleets) in the registry database (`workspaces/registry.ts`,
 * `getControlSql`), written by this app on the same footing as
 * `cp_workspace_activity` (`workspaces/activity.ts`). They are created by the
 * registry database's own migrations, not by this app's:
 *
 * - `cp_monitor_sources`: one row per source, the pooled twin of
 *   `status_monitor_sources`, carrying `shard_count` and the persisted
 *   circuit breaker (`breaker_open_until`). A process with a fleet id keeps
 *   its breakers in `cp_monitor_fleet_breakers` instead, one per (source,
 *   fleet), so one fleet's open breaker holds only its own Downs; its prober
 *   will not start without that table.
 * - `cp_monitor_prober_shards`: one lease per (source, shard), the twin of
 *   `status_monitor_leases`, for a prober with no fleet id. A prober with one
 *   leases from `cp_monitor_fleet_prober_shards` instead, one lease per
 *   (source, fleet, shard), and will not start without it.
 * - `cp_monitor_epochs`: one counter per source. Every granted shard takes the
 *   next value, so an epoch is never reused or rewound, whatever the shard
 *   count was before. Never reset it: each workspace's fence
 *   (`status_monitor_prober_claims`) remembers the highest epoch it has seen,
 *   and refuses anything lower.
 * - `cp_workspace_monitoring`: one row per workspace that has had a monitor,
 *   with its checked and heartbeat counts, its shortest interval and a
 *   `config_revision` bumped on every monitor change
 *   (`status-monitor-registry-sync-queue.ts`). Probers read it every 15 s
 *   instead of asking each workspace.
 *
 * Epoch fencing does not move: a new owner still stamps its epoch into each
 * workspace's own `status_monitor_prober_claims` row before it probes that
 * workspace (`prober-backend.ts` `assignments`), and every verdict and flush
 * compares it there.
 *
 * Every function takes the connection as its last argument, defaulting to the
 * registry connection, so tests point it at a scratch database.
 */
import { randomUUID } from 'node:crypto'
import type postgres from 'postgres'
import type { StatusMonitorSourceKind } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { fleetId } from '@/lib/server/workspaces/fleet-id'
import { getControlSql } from '@/lib/server/workspaces/registry'
import { clusterGuardTripped } from '@/lib/server/workspaces/resolver'
import {
  clearFleetStateRefusal,
  FLEET_BREAKERS_TABLE,
  isMissingTable,
  refuseFleetState,
} from '../status.fleet-state'
import type { MonitorSource, MonitorSourceRegistry } from '../status.monitor-sources'
import { LEASE_TTL_MS, matchHeld, type LeaseGrant, type ProberLeaseStore } from './prober-lease'

const log = logger.child({ component: 'prober-registry' })

/** The tables a pooled prober needs in the registry database. */
export const PROBER_REGISTRY_TABLES = [
  'cp_monitor_sources',
  'cp_monitor_prober_shards',
  'cp_monitor_epochs',
  'cp_workspace_monitoring',
] as const

/**
 * Where a prober with a fleet id leases its shards: one lease per (source,
 * fleet, shard), so fleets sharing a registry each hold their own. A prober
 * without a fleet id keeps using `cp_monitor_prober_shards`.
 */
export const FLEET_SHARDS_TABLE = 'cp_monitor_fleet_prober_shards'

/**
 * The registry tables this database lacks; empty when the migration has run.
 * With a fleet id that includes the per-fleet shard and breaker tables: such a
 * prober never falls back to the shared ones, where it would take every other
 * fleet's shards and hold every other fleet's Downs.
 */
export async function missingProberRegistryTables(
  sql: postgres.Sql = getControlSql(),
  fleet: string | null = fleetId()
): Promise<string[]> {
  const tables: string[] = [...PROBER_REGISTRY_TABLES]
  if (fleet !== null) tables.push(FLEET_SHARDS_TABLE, FLEET_BREAKERS_TABLE)
  const rows = await sql<{ name: string }[]>`
    SELECT t.name FROM unnest(${tables}::text[]) AS t(name)
    WHERE to_regclass(t.name) IS NULL
    ORDER BY t.name`
  return rows.map((r) => r.name)
}

export interface RegistryLeaseStoreOptions {
  ttlMs?: number
  /** This process's fleet id; defaults to `QUACKBACK_FLEET_ID`. Null leases fleet-wide. */
  fleet?: string | null
}

/**
 * Shard leases in the registry database: `cp_monitor_prober_shards`, or with a
 * fleet id `cp_monitor_fleet_prober_shards` keyed by that fleet too. Epochs
 * come from `cp_monitor_epochs` either way, one sequence per source shared by
 * every fleet, so no two leases carry the same epoch. After a workspace moves
 * fleet, the destination's lease can still be older than the source's last
 * stamp there; the workspace's fence refuses it until the destination
 * re-claims that shard at a newer epoch (about 30 s), then it heals.
 */
export function createRegistryLeaseStore(
  options: RegistryLeaseStoreOptions = {},
  sql: postgres.Sql = getControlSql()
): ProberLeaseStore {
  const ttlMs = options.ttlMs ?? LEASE_TTL_MS
  const fleet = options.fleet === undefined ? fleetId() : options.fleet
  const table = sql(fleet === null ? 'cp_monitor_prober_shards' : FLEET_SHARDS_TABLE)
  /** The rows of one source's leases for this process: its fleet's, if it has one. */
  const mine = (sourceId: string) =>
    fleet === null
      ? sql`source_id = ${sourceId}`
      : sql`source_id = ${sourceId} AND fleet_id = ${fleet}`

  return {
    async claim(sourceId, owner) {
      return sql.begin(async (tx) => {
        // The source row's lock orders every claim for this source, so a
        // shard read as free below is still free when it is written.
        const [source] = await tx<{ shard_count: number; enabled: boolean; kind: string }[]>`
          SELECT shard_count, enabled, kind FROM cp_monitor_sources
          WHERE id = ${sourceId} FOR UPDATE`
        if (!source || !source.enabled || source.kind !== 'probe' || source.shard_count < 1) {
          return { shardCount: 0, grants: [] }
        }
        const shardCount = source.shard_count
        if (fleet === null) {
          await tx`
            INSERT INTO cp_monitor_prober_shards (source_id, shard)
            SELECT ${sourceId}, s FROM generate_series(0, ${shardCount - 1}::integer) AS s
            ON CONFLICT (source_id, shard) DO NOTHING`
        } else {
          await tx`
            INSERT INTO cp_monitor_fleet_prober_shards (source_id, fleet_id, shard)
            SELECT ${sourceId}, ${fleet}, s FROM generate_series(0, ${shardCount - 1}::integer) AS s
            ON CONFLICT (source_id, fleet_id, shard) DO NOTHING`
        }
        const free = await tx<{ shard: number }[]>`
          SELECT shard FROM ${table}
          WHERE ${mine(sourceId)} AND shard < ${shardCount}
            AND (locked_until IS NULL OR locked_until <= now())
          ORDER BY shard`

        const grants: LeaseGrant[] = []
        for (const { shard } of free) {
          const [next] = await tx<{ epoch: string }[]>`
            INSERT INTO cp_monitor_epochs (source_id, epoch) VALUES (${sourceId}, 1)
            ON CONFLICT (source_id) DO UPDATE SET epoch = cp_monitor_epochs.epoch + 1
            RETURNING epoch`
          const epoch = Number(next!.epoch)
          const token = randomUUID()
          await tx`
            UPDATE ${table}
            SET owner = ${owner}, lease_token = ${token}, epoch = ${epoch},
                locked_until = now() + ${ttlMs}::integer * interval '1 millisecond'
            WHERE ${mine(sourceId)} AND shard = ${shard}`
          grants.push({ shard, epoch, token })
        }
        return { shardCount, grants }
      })
    },

    async renew(sourceId, owner, grants) {
      if (grants.length === 0) return []
      const rows = await sql<{ shard: number; lease_token: string }[]>`
        UPDATE ${table}
        SET locked_until = now() + ${ttlMs}::integer * interval '1 millisecond'
        WHERE ${mine(sourceId)} AND owner = ${owner}
          AND lease_token IN ${sql(grants.map((g) => g.token))}
          AND locked_until > now()
        RETURNING shard, lease_token`
      const held = new Set(rows.map((r) => `${r.shard}:${r.lease_token}`))
      return grants.filter((g) => held.has(`${g.shard}:${g.token}`))
    },

    async release(sourceId, owner, grants) {
      if (grants.length === 0) return
      await sql`
        UPDATE ${table}
        SET owner = NULL, lease_token = NULL, locked_until = NULL
        WHERE ${mine(sourceId)} AND owner = ${owner}
          AND lease_token IN ${sql(grants.map((g) => g.token))}`
    },

    async liveSourceIds() {
      const rows = await sql<{ source_id: string }[]>`
        SELECT DISTINCT source_id FROM ${table}
        WHERE locked_until > now() ${fleet === null ? sql`` : sql`AND fleet_id = ${fleet}`}`
      return new Set(rows.map((r) => r.source_id))
    },

    async held(sourceId, grants) {
      if (grants.length === 0) return []
      const rows = await sql<{ shard: number; token: string; epoch: string; live: boolean }[]>`
        SELECT shard, lease_token AS token, epoch, coalesce(locked_until > now(), false) AS live
        FROM ${table}
        WHERE ${mine(sourceId)} AND lease_token IN ${sql(grants.map((g) => g.token))}`
      return matchHeld(grants, rows)
    },
  }
}

/**
 * Every source's HTTP interface key hash, with whether it may use it. Read
 * on its own, never with the source list, so the hash stays out of
 * everything else.
 */
export async function registrySourceKeys(
  sql: postgres.Sql = getControlSql()
): Promise<SourceKeyRow[]> {
  const rows = await sql<{ id: string; key_hash: string | null; enabled: boolean; kind: string }[]>`
    SELECT id, key_hash, enabled, kind FROM cp_monitor_sources`
  return rows.map((r) => ({ id: r.id, keyHash: r.key_hash, enabled: r.enabled, kind: r.kind }))
}

export interface SourceKeyRow {
  id: string
  keyHash: string | null
  enabled: boolean
  kind: string
}

interface SourceRow {
  id: string
  kind: StatusMonitorSourceKind
  label: string | null
  region: string | null
  enabled: boolean
  shard_count: number
  breaker_open_until: Date | null
}

/**
 * How long a source's breaker reads as open while a process with a fleet id
 * finds `cp_monitor_fleet_breakers` missing. Read again after that, so it
 * closes within this long of the migration running.
 */
export const UNKNOWN_BREAKER_HOLD_MS = 60_000

/**
 * The sources and their breakers in the registry database: `cp_monitor_sources`.
 * With a fleet id (by default `QUACKBACK_FLEET_ID`) each breaker is that
 * fleet's, from `cp_monitor_fleet_breakers`, and the shared
 * `breaker_open_until` column is neither read nor written. While that table is
 * missing every source's breaker reads as open (Downs held, never confirmed on
 * another fleet's breaker), opening one fails, and the refusal is logged and
 * reported by readiness (`status.fleet-state.ts`).
 */
export function createRegistrySourceRegistry(
  sql: postgres.Sql = getControlSql(),
  fleet: string | null = fleetId()
): MonitorSourceRegistry {
  if (fleet !== null) return fleetSourceRegistry(sql, fleet)
  return {
    async listSources(): Promise<MonitorSource[]> {
      const rows = await sql<SourceRow[]>`
        SELECT id, kind, label, region, enabled, shard_count, breaker_open_until
        FROM cp_monitor_sources ORDER BY id`
      return rows.map((row) => ({
        id: row.id,
        kind: row.kind,
        label: row.label,
        region: row.region,
        enabled: row.enabled,
        shardCount: row.shard_count,
        breakerOpenUntil: row.breaker_open_until,
      }))
    },

    async openBreaker(sourceId, holdMs) {
      const [row] = await sql<{ until: Date | null }[]>`
        UPDATE cp_monitor_sources
        SET breaker_open_until = GREATEST(
              breaker_open_until, now() + ${holdMs}::integer * interval '1 millisecond'),
            updated_at = now()
        WHERE id = ${sourceId}
        RETURNING breaker_open_until AS until`
      return row?.until ?? null
    },
  }
}

function toSource(row: SourceRow): MonitorSource {
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    region: row.region,
    enabled: row.enabled,
    shardCount: row.shard_count,
    breakerOpenUntil: row.breaker_open_until,
  }
}

/** Sources with one fleet's breakers: `cp_monitor_fleet_breakers`, never the shared column. */
function fleetSourceRegistry(sql: postgres.Sql, fleet: string): MonitorSourceRegistry {
  return {
    async listSources(): Promise<MonitorSource[]> {
      try {
        const rows = await sql<SourceRow[]>`
          SELECT s.id, s.kind, s.label, s.region, s.enabled, s.shard_count,
                 b.breaker_open_until
          FROM cp_monitor_sources s
          LEFT JOIN cp_monitor_fleet_breakers b
            ON b.source_id = s.id AND b.fleet_id = ${fleet}
          ORDER BY s.id`
        clearFleetStateRefusal('breakers')
        return rows.map(toSource)
      } catch (err) {
        if (!isMissingTable(err)) throw err
        // Either table may be the missing one. Without the sources there is
        // nothing to list, so that error stands.
        const rows = await sql<Omit<SourceRow, 'breaker_open_until'>[]>`
          SELECT id, kind, label, region, enabled, shard_count
          FROM cp_monitor_sources ORDER BY id`
        refuseFleetState('breakers', fleet)
        const openUntil = new Date(Date.now() + UNKNOWN_BREAKER_HOLD_MS)
        return rows.map((row) => toSource({ ...row, breaker_open_until: openUntil }))
      }
    },

    async openBreaker(sourceId, holdMs) {
      try {
        const [row] = await sql<{ until: Date | null }[]>`
          INSERT INTO cp_monitor_fleet_breakers (source_id, fleet_id, breaker_open_until, updated_at)
          SELECT id, ${fleet}, now() + ${holdMs}::integer * interval '1 millisecond', now()
          FROM cp_monitor_sources WHERE id = ${sourceId}
          ON CONFLICT (source_id, fleet_id) DO UPDATE SET
            breaker_open_until = GREATEST(
              cp_monitor_fleet_breakers.breaker_open_until, excluded.breaker_open_until),
            updated_at = now()
          RETURNING breaker_open_until AS until`
        clearFleetStateRefusal('breakers')
        return row?.until ?? null
      } catch (err) {
        if (isMissingTable(err)) refuseFleetState('breakers', fleet)
        throw err
      }
    },
  }
}

/** One workspace's line in the monitoring index. */
export interface WorkspaceMonitoringRow {
  workspaceKey: string
  configRevision: number
}

/**
 * Active workspaces with at least one checked monitor, and each one's
 * `config_revision`. A suspended or removed workspace is left out even when
 * its row remains.
 *
 * With a fleet id only that fleet's workspaces are listed. Without one, the
 * list is empty (and an error is logged) while the registry spans more than
 * one database cluster, by the same count the fleet listing uses
 * (`clusterGuardTripped`): probing every fleet's monitors from one process is
 * the mistake a fleet id exists to prevent.
 */
export async function listMonitoredWorkspaces(
  sql: postgres.Sql = getControlSql(),
  fleet: string | null = fleetId(),
  guardTripped: () => Promise<boolean> = clusterGuardTripped
): Promise<WorkspaceMonitoringRow[]> {
  if (fleet === null && (await guardTripped())) {
    log.error(
      'the registry spans more than one database cluster and QUACKBACK_FLEET_ID is unset; ' +
        'probing no monitors'
    )
    return []
  }
  const rows = await sql<{ workspace_key: string; config_revision: string }[]>`
    SELECT m.workspace_key, m.config_revision
    FROM cp_workspace_monitoring m
    JOIN cp_workspace_registry r ON r.workspace_key = m.workspace_key
    WHERE r.state = 'active' AND m.checked_count > 0
      ${fleet === null ? sql`` : sql`AND r.pg_cluster_id = ${fleet}`}
    ORDER BY m.workspace_key`
  return rows.map((r) => ({
    workspaceKey: r.workspace_key,
    configRevision: Number(r.config_revision),
  }))
}

/** What a workspace's monitors add up to, as the index records it. */
export interface WorkspaceMonitoringCounts {
  checkedCount: number
  heartbeatCount: number
  /** The shortest checked interval in seconds; null without a checked monitor. */
  minIntervalSeconds: number | null
}

/** Record a workspace's counts and bump its `config_revision`, so probers reload it. */
export async function writeWorkspaceMonitoring(
  workspaceKey: string,
  counts: WorkspaceMonitoringCounts,
  sql: postgres.Sql = getControlSql()
): Promise<void> {
  await sql`
    INSERT INTO cp_workspace_monitoring
      (workspace_key, checked_count, heartbeat_count, min_interval_s, config_revision, updated_at)
    VALUES (${workspaceKey}, ${counts.checkedCount}, ${counts.heartbeatCount},
            ${counts.minIntervalSeconds}, 1, now())
    ON CONFLICT (workspace_key) DO UPDATE SET
      checked_count = excluded.checked_count,
      heartbeat_count = excluded.heartbeat_count,
      min_interval_s = excluded.min_interval_s,
      config_revision = cp_workspace_monitoring.config_revision + 1,
      updated_at = now()`
}
