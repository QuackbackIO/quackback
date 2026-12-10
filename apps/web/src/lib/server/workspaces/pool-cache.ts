/**
 * The workspace-keyed connection-pool cache (SAAS-HOSTING-STACK.md §6).
 *
 * One process, many workspaces, one database each. This is the LRU that turns
 * a resolved workspace record into a live `postgres.js` pool, and it is where the
 * §3 fingerprint assertion is enforced — once per pool, not once per request.
 *
 * ## Eviction is the cost model, not memory hygiene
 *
 * The fleet suspends a compute when **no client is connected**. An open pool holds
 * the database awake, so eviction is the single thing that makes an idle workspace
 * cost storage only instead of running compute indefinitely. The
 * same silence is what lets a Railway `role=web` service sleep, since Railway's
 * rule triggers on ten minutes without an *outbound* packet.
 *
 * So `workspacePoolIdleSeconds` must sit comfortably below **both** the
 * database `suspend_timeout_seconds` (300s by default) and Railway's 600s window. Get it
 * wrong and every workspace ever routed to an instance stays awake forever —
 * silently, with no functional signal that the cost model has stopped working.
 * That is why `poolsEvicted` is a first-class counter here rather than a debug
 * log: it is the only observable that distinguishes "working" from "quietly
 * costing money".
 *
 * Request-path pools still evict after `workspacePoolIdleSeconds`. The job
 * worker holds its own per-workspace connections for as long as the loop runs.
 *
 * ## Credential rotation
 *
 * The record carries `dbRole` as a field precisely because passwords rotate
 * underneath a live pool. `postgres.js` accepts a *function* for `password` and
 * calls it on every new connection, so rotation is handled by re-resolving
 * rather than by wedging: an existing socket keeps working, and the next one
 * picks up the new password. A pool whose credential is revoked outright fails
 * its next connection, is evicted, and is rebuilt on the following request.
 */
import postgres from 'postgres'
import { createDbFromSql, type Database } from '@quackback/db/client'
import { config } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { runWithLogContext } from '@/lib/server/log-context'
import { countingQueryLogger } from '@/lib/server/request-metrics'
import { ensureWorkspaceSchemaCurrent } from '@/lib/server/fleet/ensure-schema-current'
import { assertSchemaFloor } from '@/lib/server/fleet/schema-floor'
import { assertAppFloor, recordServedVersion } from '@quackback/db/upgrade-state'
import {
  evaluateSecretKeyCanary,
  evaluateWorkspaceIdentity,
  observeWorkspaceIdentity,
  WorkspaceFingerprintRefusal,
} from './fingerprint'
import { openWorkspaceSecret } from './vendor/fleet-secrets'
import type { WorkspaceDescriptor } from './registry'
import { isPooledTenancy } from './mode'
import { fleetDatabaseHostRefusal, fleetId } from './fleet-id'
import { directoryActive, directoryFetchedAt, directoryWorkspace } from './directory'
import { getWorkspaceScope } from './workspace-context'
import { clearWorkspaceSecretsCache, resolveWorkspaceSecrets } from './workspace-secrets'
import { parseSecretRef, redactRef, withPassword } from './vendor/secret-ref'
import type { ResolvedWorkspaceSecrets } from './vendor/workspace-secret-resolution'

const log = logger.child({ component: 'workspace-pool-cache' })

export type EvictionReason =
  'idle' | 'lru' | 'revision' | 'refused' | 'shutdown' | 'manual' | 'left_fleet'

interface PoolEntry {
  workspaceKey: string
  revision: number
  sql: postgres.Sql
  db: Database
  createdAt: number
  lastUsedAt: number
  /** Transactions open on this pool. The idle sweep never closes a pool mid-transaction. */
  openTransactions: number
  /**
   * Sweeps and jobs running against this pool (see {@link holdWorkspacePool}).
   * Neither the idle sweep nor the LRU cap closes a pool that is held.
   */
  holds: number
  /**
   * Resolves once the database has proven it is the one the registry named AND
   * this process has proven it holds that workspace's own `SECRET_KEY`. It yields
   * the resolved secret bundle, so "verified" and "has credentials" are one
   * state rather than two that can disagree.
   */
  verification: Promise<ResolvedWorkspaceSecrets>
}

/** Insertion order is the LRU order; a touch is delete-then-set. */
const pools = new Map<string, PoolEntry>()

let sweeper: ReturnType<typeof setInterval> | null = null

const stats = {
  created: 0,
  evicted: 0,
  evictedByReason: {} as Record<EvictionReason, number>,
  refusals: 0,
  firstCreatedAt: 0,
}

export interface PoolCacheStats {
  live: number
  created: number
  evicted: number
  evictedByReason: Record<string, number>
  refusals: number
  /** The §6 metric: pools evicted per hour since the first pool was created. */
  evictionsPerHour: number
  uptimeSeconds: number
}

export function getPoolCacheStats(): PoolCacheStats {
  const rawUptimeMs = stats.firstCreatedAt ? Date.now() - stats.firstCreatedAt : 0
  // Floor the window at one second. A rate over a sub-millisecond window is
  // either infinity or zero depending on clock granularity, and neither is a
  // number anyone should page on.
  const windowMs = Math.max(1_000, rawUptimeMs)
  return {
    live: pools.size,
    created: stats.created,
    evicted: stats.evicted,
    evictedByReason: { ...stats.evictedByReason },
    refusals: stats.refusals,
    evictionsPerHour: stats.firstCreatedAt ? (stats.evicted * 3_600_000) / windowMs : 0,
    uptimeSeconds: Math.round(rawUptimeMs / 1000),
  }
}

export interface AcquiredPool {
  sql: postgres.Sql
  db: Database
  /** Resolved on this same checkout — see `workspace-secrets.ts`. */
  secrets: ResolvedWorkspaceSecrets
}

/**
 * Get (or build) the pool for a workspace, verified.
 *
 * The fingerprint promise is awaited on **every** acquisition, not only on
 * creation. It resolves instantly for a verified pool, but it means a refusal
 * cannot be raced past by a second concurrent request arriving while the first
 * is still checking.
 */
export async function acquireWorkspacePool(workspace: WorkspaceDescriptor): Promise<AcquiredPool> {
  let entry = pools.get(workspace.workspaceKey)

  if (entry && entry.revision !== workspace.revision) {
    // The control plane changed something — a rotated role, a repointed
    // database, a new fingerprint. Rebuild rather than reason about which
    // fields are safe to keep.
    await evict(workspace.workspaceKey, 'revision')
    entry = undefined
  }

  if (!entry) {
    assertFleetDatabaseHost(workspace)
    entry = createEntry(workspace)
    pools.set(workspace.workspaceKey, entry)
    stats.created += 1
    if (!stats.firstCreatedAt) stats.firstCreatedAt = Date.now()
    ensureSweeper()
    await enforceCap(workspace.workspaceKey)
  } else {
    // Touch: re-insert to move to the MRU end.
    pools.delete(workspace.workspaceKey)
    pools.set(workspace.workspaceKey, entry)
  }

  entry.lastUsedAt = Date.now()

  let secrets: ResolvedWorkspaceSecrets
  try {
    secrets = await entry.verification
  } catch (err) {
    stats.refusals += 1
    await evict(workspace.workspaceKey, 'refused')
    throw err
  }

  return { sql: entry.sql, db: entry.db, secrets }
}

function createEntry(workspace: WorkspaceDescriptor): PoolEntry {
  const sql = postgres(workspace.database.pooledUrl, {
    // Small on purpose. One instance holds N workspace pools, and the fleet
    // pooler multiplexes to a much smaller number of backends anyway; 10 per
    // workspace would be N×10 sockets for no throughput.
    max: config.workspacePoolMax,
    // Keep protocol-level prepared statements. Verified safe through the
    // transaction-mode pooler under real backend reassignment; the boundary is
    // that Drizzle emits explicit column lists, so a hand-written `SELECT *` in
    // a migration-adjacent path would break it.
    prepare: true,
    // Below the database suspend timeout AND Railway's sleep window. This is
    // the number the cost model rests on.
    idle_timeout: config.workspacePoolIdleSeconds,
    connect_timeout: 15,
    // Never look custom types up at runtime. The driver does that lookup on a
    // different connection while the one that met the type (the pgvector
    // column on posts, say) waits with its pooler slot still held. When the
    // fleet pooler has fewer slots per database than this pool has
    // connections, the lookup never gets one, and the workspace hangs until
    // the pooler's wait timeout. Drizzle maps these columns itself; a raw
    // query that selects an array of a custom type or a domain-typed column
    // gets a string and must parse it.
    fetch_types: false,
    password: () => resolvePassword(workspace),
    onnotice: () => {},
  })

  const db = createDbFromSql(sql, { logger: countingQueryLogger })

  const entry: PoolEntry = {
    workspaceKey: workspace.workspaceKey,
    revision: workspace.revision,
    sql,
    db,
    createdAt: Date.now(),
    lastUsedAt: Date.now(),
    openTransactions: 0,
    holds: 0,
    verification: verifyWorkspaceDatabase(workspace, sql),
  }
  trackTransactions(entry)
  // A rejected verification promise with no attached handler would surface as an
  // unhandled rejection before the first `await` reaches it.
  entry.verification.catch(() => {})
  return entry
}

/**
 * Count the transactions open on a pool, and treat the end of one as use.
 *
 * `lastUsedAt` is otherwise only set when a request checks the pool out, so a
 * transaction that runs longer than the idle window would look idle and have
 * its connection closed underneath it.
 */
function trackTransactions(entry: PoolEntry): void {
  const transaction = entry.db.transaction.bind(entry.db)
  entry.db.transaction = (async (...args: Parameters<typeof transaction>) => {
    entry.openTransactions += 1
    try {
      return await transaction(...args)
    } finally {
      entry.openTransactions -= 1
      entry.lastUsedAt = Date.now()
    }
  }) as typeof entry.db.transaction
}

/** True while a transaction or a held sweep or job is using the pool. */
function isInUse(entry: PoolEntry): boolean {
  return entry.openTransactions > 0 || entry.holds > 0
}

/**
 * Mark a workspace's pool as in use for as long as `body` runs.
 *
 * `lastUsedAt` moves when the pool is checked out and when a transaction
 * ends. A sweep checks its pool out once and may then wait minutes on an AI
 * provider between plain queries, so without a hold it looks idle and the idle
 * sweep closes its connections underneath it: every later query fails with
 * CONNECTION_ENDED. Letting go counts as use. A key with no pool here (another
 * process's, or one already evicted) just runs `body`.
 */
export async function holdWorkspacePool<T>(
  workspaceKey: string,
  body: () => Promise<T>
): Promise<T> {
  const entry = pools.get(workspaceKey)
  if (!entry) return body()
  entry.holds += 1
  try {
    return await body()
  } finally {
    entry.holds -= 1
    entry.lastUsedAt = Date.now()
  }
}

/**
 * Dereference a workspace's database credential.
 *
 * Exported because the queue tier's `LISTEN` connections terminate at the
 * **direct** endpoint rather than at the pooled one, so they are built outside
 * this cache and still need the same credential — resolved by the same function
 * so a rotation cannot be picked up by one path and missed by the other.
 */
export async function resolveWorkspacePassword(workspace: WorkspaceDescriptor): Promise<string> {
  return resolvePassword(workspace)
}

/**
 * The direct DSN for the active workspace, for a connection that must not go
 * through a transaction-mode pooler: a `LISTEN`, or a `CREATE INDEX
 * CONCURRENTLY` that can take minutes.
 *
 * Single-workspace installs use `DATABASE_URL`, which for a self-hosted
 * deployment already is a direct session-mode connection. Pooled installs must
 * reach for the registry's `directUrl`: the pooled URL would register a LISTEN
 * and deliver nothing.
 */
export async function directConnection(): Promise<{
  url: string
  password?: () => Promise<string>
}> {
  if (!isPooledTenancy()) return { url: config.databaseUrl }
  const scope = getWorkspaceScope()
  if (!scope) {
    throw new Error(
      'a direct connection requires a workspace scope under QUACKBACK_TENANCY=pooled: ' +
        "it is built from this workspace's direct DSN."
    )
  }
  const workspace = scope.workspace
  return { url: workspace.database.directUrl, password: () => resolveWorkspacePassword(workspace) }
}

/** The code a refusal by {@link assertFleetDatabaseHost} carries. */
export const FLEET_DATABASE_HOST_REFUSAL_CODE = 'database_host_not_in_fleet'

/**
 * Refuse, before any socket is opened, a workspace database this fleet is not
 * allowed to reach (`QUACKBACK_FLEET_PG_HOSTS`). A no-op when no list is set.
 * Called where a pool is built and where a password is resolved, which between
 * them cover every path that connects to a workspace database by its record.
 */
function assertFleetDatabaseHost(workspace: WorkspaceDescriptor): void {
  const refusal = fleetDatabaseHostRefusal(workspace.database)
  if (refusal === null) return
  throw Object.assign(new Error(`${workspace.workspaceKey}: ${refusal}`), {
    code: FLEET_DATABASE_HOST_REFUSAL_CODE,
  })
}

async function resolvePassword(workspace: WorkspaceDescriptor): Promise<string> {
  assertFleetDatabaseHost(workspace)
  const ref = workspace.database.credentialRef
  const parsed = parseSecretRef(ref)
  switch (parsed.scheme) {
    case 'sealed+aead': {
      if (parsed.purpose !== 'db') {
        throw new Error(
          `${redactRef(ref)} is sealed for '${parsed.purpose}', not a database password`
        )
      }
      const root = config.fleetRootKey
      if (!root) {
        throw new Error(`${redactRef(ref)} needs QUACKBACK_FLEET_ROOT_KEY`)
      }
      return openWorkspaceSecret(
        root,
        {
          generation: parsed.generation,
          workspaceKey: parsed.workspaceKey,
          purpose: 'db',
        },
        parsed.blob
      )
    }
    case 'env': {
      const value = process.env[parsed.variable]
      if (!value) {
        throw new Error(`${redactRef(ref)} names ${parsed.variable}, which is unset`)
      }
      return value
    }
    case 'derived+hkdf':
      throw new Error(`${parsed.scheme}:// refs hold application secrets, not database credentials`)
  }
}

/**
 * The assertion, run once per pool.
 *
 * On refusal the credential memo is dropped too: the commonest cause of a
 * refusal that later resolves itself is a rotation mid-flight, and leaving a
 * stale password memoised would make the retry fail for a second, unrelated
 * reason.
 *
 * Shared by the request pool cache and by `openWorkspaceDirectPool` below, so the
 * pooled and direct paths cannot disagree about whether a database really is the
 * workspace the registry named. A second copy of a fail-closed identity check is a
 * second copy that can drift open.
 */
async function verifyWorkspaceDatabase(
  workspace: WorkspaceDescriptor,
  sql: postgres.Sql
): Promise<ResolvedWorkspaceSecrets> {
  // Resolve the credential once, eagerly, before the first connection. Not for
  // caching — `postgres.js` calls the provider per connection either way — but
  // for the error. A password provider that throws is swallowed by the driver
  // and reported as `CONNECT_TIMEOUT` fifteen seconds later, which is both slow
  // and names the wrong cause; a missing secret should say so immediately.
  const password = await resolvePassword(workspace)

  // Before the first query, and before the fingerprint. An unresolvable
  // `SECRET_KEY` is not a degraded workspace, it is a workspace this process must not
  // touch — every write path downstream would encrypt under the fleet-wide key.
  // Resolving it here is also what makes it atomic with the DSN: both come off
  // the one descriptor this function was handed.
  const secrets = await resolveWorkspaceSecrets(workspace)

  // The resolved key goes in with the read: the identity question includes
  // whether this key opens ciphertext the database is already holding, and that
  // has to be answered from a sample rather than from the minted canary alone.
  const observed = await observeWorkspaceIdentity(sql, secrets.secretKey, workspace.workspaceKey)
  const verdict = evaluateWorkspaceIdentity(workspace.fingerprint, workspace.physical, observed)
  const keyVerdict = verdict.ok
    ? evaluateSecretKeyCanary(
        workspace.workspaceKey,
        secrets.secretKey,
        observed.secretCanary,
        observed.storedCiphertext
      )
    : verdict
  if (keyVerdict.ok) {
    // Identity first, then schema. A mint migrated by a lagging CP vendor
    // snapshot is otherwise Ready and 500s on `settings` (explicit column
    // lists, missing column). Catch up to this build, then the MIN_SCHEMA_VERSION
    // floor — asking a database we have not identified what version it is at
    // would be answering the second question before the first.
    //
    // Before either, the app floor: is this build too OLD for the database? A
    // build below `min_app_version` must not migrate, seed or serve it, so the
    // question comes ahead of the catch-up. One read on the connection this
    // checkout already opened, once per pool; this is the whole of what a
    // pooled replica does here, and it holds no lease in the workspace
    // database, because a heartbeat would keep an idle workspace awake.
    await assertAppFloor(sql)
    await ensureWorkspaceSchemaCurrent({
      workspaceKey: workspace.workspaceKey,
      sql,
      directConnectionString: withPassword(workspace.database.directUrl, password),
    })
    await assertSchemaFloor(workspace.workspaceKey, sql)
    // That this build has served this database: its first boot and the
    // last-served version. A record, never a gate, so checkout does not wait
    // for it: the pool is handed out while its two or three statements run
    // behind the first request, and a failure is only logged.
    void recordServedVersion(sql).catch((err) =>
      log.warn(
        { workspaceKey: workspace.workspaceKey, err },
        'could not record the served app version'
      )
    )
    log.info(
      {
        workspaceKey: workspace.workspaceKey,
        selfReportedWorkspaceId: observed.selfReportedWorkspaceId,
        stampSource: observed.stampSource,
        catalogName: observed.physical.currentDatabase,
        catalogOid: observed.physical.catalogOid,
        storageResolved: secrets.storage !== null,
        // Which of the four evidence states the key check cleared on. A fleet
        // where this reads `absent` everywhere is a fleet where the canary is
        // again the only thing being checked, and that is worth being able to
        // see rather than infer.
        storedCiphertext: observed.storedCiphertext,
      },
      'workspace database fingerprint verified'
    )
    return secrets
  }

  // A refused pool must not leave a resolved bundle memoised: the commonest
  // recoverable cause is a rotation mid-flight, and the retry has to re-resolve
  // rather than re-fail on the value that was already wrong.
  clearWorkspaceSecretsCache(workspace.workspaceKey)

  log.error(
    {
      workspaceKey: workspace.workspaceKey,
      code: keyVerdict.code,
      detail: keyVerdict.detail,
      observedSelfReportedWorkspaceId: observed.selfReportedWorkspaceId,
      observedCatalogName: observed.physical.currentDatabase,
      expectedCatalogName: workspace.physical.catalogName,
      observedCatalogOid: observed.physical.catalogOid,
      expectedCatalogOid: workspace.physical.catalogOid,
    },
    'workspace database fingerprint REFUSED'
  )
  throw new WorkspaceFingerprintRefusal(workspace.workspaceKey, keyVerdict.code, keyVerdict.detail)
}

async function enforceCap(keepWorkspaceKey: string): Promise<void> {
  const cap = config.workspacePoolMaxEntries
  while (pools.size > cap) {
    // Map iteration is insertion order, so the first key is the least recently
    // used. Never evict the workspace we are about to serve, or one in use: the
    // cap is a soft bound, and going over it beats failing work mid-flight.
    let victim: string | null = null
    for (const [key, entry] of pools) {
      if (key !== keepWorkspaceKey && !isInUse(entry)) {
        victim = key
        break
      }
    }
    if (victim === null) return
    await evict(victim, 'lru')
  }
}

/**
 * A workspace's own **direct** (session-mode) pool, outside this cache.
 *
 * The job worker needs three things this cache cannot give it: the *direct*
 * endpoint (a transaction pooler accepts a `LISTEN` and delivers nothing), a
 * connection that is never evicted by request-traffic LRU pressure, and a
 * lifetime it controls. So it opens its own — but through this module, because
 * this is the layer that builds `Database` handles and, more importantly,
 * because the §3 assertion must be the *same* assertion. A second copy of a
 * fail-closed identity check is a second copy that can drift open.
 *
 * Deliberately NOT registered in `pools`: this handle is not a request pool, it
 * must not be handed to a request, and it must not be counted in the eviction
 * metric that measures whether idle workspaces can suspend.
 *
 * Throws on refusal, exactly as `acquireWorkspacePool` does. The caller decides
 * what a refused workspace costs; for the job worker it costs that workspace its
 * loop and nothing else.
 */
export interface DirectWorkspacePool {
  sql: postgres.Sql
  db: Database
  secrets: ResolvedWorkspaceSecrets
  close(): Promise<void>
}

export async function openWorkspaceDirectPool(
  workspace: WorkspaceDescriptor,
  opts: { max?: number } = {}
): Promise<DirectWorkspacePool> {
  assertFleetDatabaseHost(workspace)
  const sql = postgres(workspace.database.directUrl, {
    max: opts.max ?? 1,
    // An always-warm tier: letting the connection lapse would pay a reconnect on
    // every wake, and the whole point of the doorbell is that work starts now.
    idle_timeout: 0,
    connect_timeout: 15,
    prepare: true,
    // As for the request pool: no runtime type lookup on a second connection.
    fetch_types: false,
    password: () => resolvePassword(workspace),
    onnotice: () => {},
  })
  try {
    const secrets = await verifyWorkspaceDatabase(workspace, sql)
    return {
      sql,
      db: createDbFromSql(sql, { logger: countingQueryLogger }),
      secrets,
      close: () =>
        sql
          .end({ timeout: 5 })
          .then(() => undefined)
          .catch(() => undefined),
    }
  } catch (err) {
    await sql.end({ timeout: 5 }).catch(() => {})
    throw err
  }
}

/** Close and forget a workspace's pool. Idempotent. */
export async function evict(workspaceKey: string, reason: EvictionReason): Promise<boolean> {
  const entry = pools.get(workspaceKey)
  if (!entry) return false
  pools.delete(workspaceKey)
  stats.evicted += 1
  stats.evictedByReason[reason] = (stats.evictedByReason[reason] ?? 0) + 1
  const ageMs = Date.now() - entry.createdAt
  const idleMs = Date.now() - entry.lastUsedAt
  log.info({ workspaceKey, reason, age_ms: ageMs, idle_ms: idleMs }, 'workspace pool evicted')
  await entry.sql.end({ timeout: 5 }).catch(() => {})
  return true
}

/**
 * Close pools that have been idle past the threshold.
 *
 * `postgres.js` already closes idle *sockets* after `idle_timeout`, which is
 * what actually lets the compute suspend. This sweep additionally drops the pool
 * object, which is what stops a workspace that was routed here once from holding a
 * slot in the LRU forever, and what makes the eviction counter meaningful.
 */
export async function sweepIdlePools(now = Date.now()): Promise<number> {
  const thresholdMs = config.workspacePoolIdleSeconds * 1000
  const doomed: Array<[string, EvictionReason]> = []
  for (const [workspaceKey, entry] of pools) {
    if (workspaceLeftFleet(workspaceKey, entry.createdAt)) doomed.push([workspaceKey, 'left_fleet'])
    else if (isInUse(entry)) continue
    else if (now - entry.lastUsedAt >= thresholdMs) doomed.push([workspaceKey, 'idle'])
  }
  for (const [workspaceKey, reason] of doomed) await evict(workspaceKey, reason)
  for (const hook of sweepHooks) {
    await hook().catch((err: unknown) => log.warn({ err }, 'pool sweep hook failed'))
  }
  return doomed.length
}

/**
 * Other per-workspace connections (realtime LISTEN) that must close when their
 * workspace leaves the fleet. Each hook runs after every sweep and uses
 * {@link workspaceLeftFleet}; registered by the module that owns them, which
 * already imports this one.
 */
const sweepHooks = new Set<() => Promise<void>>()

/** Run `hook` after every pool sweep. Returns a function that removes it. */
export function onPoolSweep(hook: () => Promise<void>): () => void {
  sweepHooks.add(hook)
  return () => sweepHooks.delete(hook)
}

/**
 * This fleet no longer serves the workspace: the directory holds it in a state
 * it does not serve (suspended, say), or a pull whose snapshot was taken after
 * `openedAt` (when the pool or connection was built) does not hold it at all (moved to another fleet,
 * deleted). That covers every way a pool is built: from the directory, a
 * registry fallthrough or a descriptor a job held. A workspace created since
 * the last pull keeps its pool until a later pull has had the chance to see it.
 * The pool is closed even while busy; the driver lets running queries finish
 * for a few seconds first.
 */
export function workspaceLeftFleet(workspaceKey: string, openedAt: number): boolean {
  if (fleetId() === null || directoryActive() === null) return false
  const held = directoryWorkspace(workspaceKey)
  if (held) return held.kind !== 'ok'
  return (directoryFetchedAt() ?? 0) > openedAt
}

function ensureSweeper(): void {
  if (sweeper) return
  const periodMs = Math.max(5_000, Math.floor((config.workspacePoolIdleSeconds * 1000) / 3))
  sweeper = setInterval(() => {
    // Open a fresh log context. The first pool is created inside a request, so
    // the interval inherits that request's AsyncLocalStorage store — and every
    // eviction for the life of the process would then be stamped with one
    // long-finished request's id and route. A log line that names a request
    // which did not cause it is worse than one with no request at all.
    void runWithLogContext(
      { request_id: crypto.randomUUID(), route: 'sweep:workspace-pools' },
      () => sweepIdlePools().catch((err) => log.warn({ err }, 'idle pool sweep failed'))
    )
  }, periodMs)
  // Never hold the process open. An eviction sweeper that prevented exit would
  // be the same class of bug as a pool that prevents suspend.
  sweeper.unref?.()
}

export async function closeAllWorkspacePools(): Promise<void> {
  if (sweeper) {
    clearInterval(sweeper)
    sweeper = null
  }
  const ids = [...pools.keys()]
  for (const id of ids) await evict(id, 'shutdown')
}

/** Test seam: forget everything, including counters. */
export async function __resetPoolCacheForTests(): Promise<void> {
  await closeAllWorkspacePools()
  stats.created = 0
  stats.evicted = 0
  stats.evictedByReason = {} as Record<EvictionReason, number>
  stats.refusals = 0
  stats.firstCreatedAt = 0
}
