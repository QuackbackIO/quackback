/**
 * Host header → verified workspace scope, with the in-process caches that keep it
 * off the request critical path.
 *
 * Two caches, deliberately separate:
 *
 * - **The registry cache** is keyed by hostname with a short TTL. A control-DB
 *   round trip per request would put the control plane on every page render.
 *   `revision` is bumped by a database trigger on any change — including a
 *   hand-run `UPDATE` during an incident — so it is a safe invalidation key, and
 *   the pool cache rebuilds on a revision change even inside the TTL window.
 * - **The pool cache** is keyed by workspace id and holds the sockets. Its lifetime
 *   is governed by idle eviction, not by the registry TTL, because eviction is
 *   the cost model (see `pool-cache.ts`).
 *
 * Negative results are cached too, and for the same reason: an unknown host is
 * exactly what a scanner sends, and an uncached miss makes the control database
 * the target.
 *
 * With a fleet id (`fleet-id.ts`) the fleet directory (`directory.ts`) comes
 * first. It answers every host and workspace on this fleet from memory, and the
 * caches above only ever hold the answers for what it did not know: a workspace
 * created since its last pull, another fleet's host (`other_fleet`), or a host
 * nobody claims. Those registry reads are narrowed to this fleet, and skipped
 * while the control database is failing.
 */
import { errorMessageForLog } from '@quackback/logger/errors'
import { config } from '@/lib/server/config'
import { SCHEMA_FLOOR_REFUSAL_CODE } from '@/lib/server/fleet/schema-floor'
import { logger } from '@/lib/server/logger'
import {
  DATABASE_UNAVAILABLE_CODE,
  isDatabaseUnavailableError,
} from '@/lib/server/database-unavailable'
import { acquireWorkspacePool } from './pool-cache'
import {
  directoryActive,
  directoryControlDown,
  directoryHost,
  directoryWorkspace,
} from './directory'
import { fleetId } from './fleet-id'
import {
  clustersOf,
  listActiveWorkspaces,
  normalizeHostHeader,
  resolveWorkspaceById,
  resolveWorkspaceByHostname,
  type ActiveWorkspaces,
  type WorkspaceDescriptor,
  type WorkspaceLookup,
} from './registry'
import {
  createWorkspaceScope,
  type WorkspaceScope,
  type WorkspaceScopeOrigin,
} from './workspace-context'

const log = logger.child({ component: 'workspace-resolver' })

interface CacheEntry {
  lookup: WorkspaceLookup
  expiresAt: number
}

const byHostname = new Map<string, CacheEntry>()
const byWorkspaceKey = new Map<string, CacheEntry>()

/**
 * A miss is cached for a shorter window than a hit. A newly provisioned workspace
 * should start serving promptly; a scan for `wp-admin.example.com` should not
 * reach Postgres twice.
 */
function missTtlMs(): number {
  return Math.min(config.workspaceRegistryTtlMs, 5_000)
}

export function invalidateWorkspaceCache(hostnameOrWorkspaceKey?: string): void {
  if (!hostnameOrWorkspaceKey) {
    byHostname.clear()
    byWorkspaceKey.clear()
    return
  }
  byHostname.delete(hostnameOrWorkspaceKey)
  byWorkspaceKey.delete(hostnameOrWorkspaceKey)
}

/**
 * The registry cannot be asked: this process has a fleet id, its directory is
 * loaded, and the last pull failed. A lookup that neither the directory nor the
 * caches can answer is then `registry_unavailable` (503, try again), never a
 * 404: "gone" and "elsewhere" cannot be told apart.
 */
function registryUnreachable(fleet: string | null): boolean {
  return fleet !== null && directoryControlDown()
}

/** Resolve a Host header to a registry lookup, cached. */
export async function lookupWorkspaceByHost(hostHeader: string | null): Promise<WorkspaceLookup> {
  const hostname = normalizeHostHeader(hostHeader)
  if (hostname === null) return { kind: 'unknown_host', hostname: String(hostHeader ?? '') }

  // With a fleet id the directory comes first, and a hit there is final.
  const fleet = fleetId()
  const known = fleet === null ? undefined : directoryHost(hostname)
  if (known) return known

  const now = Date.now()
  const hit = byHostname.get(hostname)
  if (hit && hit.expiresAt > now) return hit.lookup
  if (registryUnreachable(fleet)) return { kind: 'registry_unavailable', hostname }

  const lookup =
    fleet === null
      ? await resolveWorkspaceByHostname(hostname)
      : await resolveWorkspaceByHostname(hostname, undefined, fleet)
  const ttl = lookup.kind === 'ok' ? config.workspaceRegistryTtlMs : missTtlMs()
  byHostname.set(hostname, { lookup, expiresAt: now + ttl })
  if (lookup.kind === 'ok') {
    byWorkspaceKey.set(lookup.workspace.workspaceKey, { lookup, expiresAt: now + ttl })
  }
  return lookup
}

/** Resolve a workspace id to a registry lookup, cached. For background subsystems. */
export async function lookupWorkspaceById(workspaceKey: string): Promise<WorkspaceLookup> {
  const fleet = fleetId()
  const known = fleet === null ? undefined : directoryWorkspace(workspaceKey)
  if (known) return known

  const now = Date.now()
  const hit = byWorkspaceKey.get(workspaceKey)
  if (hit && hit.expiresAt > now) return hit.lookup
  if (registryUnreachable(fleet)) return { kind: 'registry_unavailable', workspaceKey }

  const lookup = await readWorkspaceByIdFromRegistry(workspaceKey, fleet)
  const ttl = lookup.kind === 'ok' ? config.workspaceRegistryTtlMs : missTtlMs()
  byWorkspaceKey.set(workspaceKey, { lookup, expiresAt: now + ttl })
  return lookup
}

/**
 * A workspace id to a lookup, uncached: for a caller that must see the record
 * as it is now (the job worker starting a loop). With a fleet id that is the
 * directory, which is as fresh as anything this process holds.
 */
export async function readWorkspaceById(workspaceKey: string): Promise<WorkspaceLookup> {
  const fleet = fleetId()
  const known = fleet === null ? undefined : directoryWorkspace(workspaceKey)
  if (known) return known
  if (registryUnreachable(fleet)) return { kind: 'registry_unavailable', workspaceKey }
  if (await clusterGuardTripped()) {
    log.error(
      { workspaceKey },
      'not reading a workspace: the registry spans more than one database cluster and ' +
        'QUACKBACK_FLEET_ID is unset'
    )
    return { kind: 'registry_unavailable', workspaceKey }
  }
  return readWorkspaceByIdFromRegistry(workspaceKey, fleet)
}

function readWorkspaceByIdFromRegistry(
  workspaceKey: string,
  fleet: string | null
): Promise<WorkspaceLookup> {
  return fleet === null
    ? resolveWorkspaceById(workspaceKey)
    : resolveWorkspaceById(workspaceKey, undefined, fleet)
}

/**
 * Every active workspace this process serves, for fleet-wide passes.
 *
 * With a fleet id, the directory once it has loaded, and before that the
 * registry narrowed to this fleet. Without one, the whole registry, as before,
 * unless its rows span more than one cluster ({@link clustersOf}): then the
 * listing is withheld (logged, empty, marked) on every call, so a second
 * cluster appearing later stops sweeps, job loops and the migrator at their
 * next pass rather than at the next restart.
 */
export async function listServedWorkspaces(): Promise<ActiveWorkspaces> {
  const fleet = fleetId()
  if (fleet !== null) return directoryActive() ?? listActiveWorkspaces(undefined, fleet)
  const listed = await listActiveWorkspaces()
  const clusters = noteClusters(clustersOf(listed.workspaces))
  if (clusters > 1) {
    log.error(
      { clusters },
      'active registry rows span more than one database cluster and QUACKBACK_FLEET_ID is ' +
        'unset; listing no workspaces'
    )
    return { workspaces: [], refused: [], withheld: 'multiple_clusters' }
  }
  return listed
}

/** How long a cluster count is reused by callers that do not list. */
export const CLUSTER_CHECK_MEMO_MS = 30_000
/** How long a caller waits for a fresh count before answering from the last one. */
export const CLUSTER_CHECK_WAIT_MS = 2_000
let clusterCheck: { at: number; clusters: number } | null = null
let clusterCheckInFlight: Promise<void> | null = null

function noteClusters(clusters: number): number {
  clusterCheck = { at: Date.now(), clusters }
  return clusters
}

/**
 * Does this process have no fleet id while the registry spans more than one
 * cluster? For callers that do not list (readiness, the prober's index, a job
 * wake): the same count {@link listServedWorkspaces} makes, shared by all of
 * them and reused for {@link CLUSTER_CHECK_MEMO_MS}. Always false with a fleet
 * id.
 *
 * Only a positive count trips it. A listing that fails, or takes longer than
 * {@link CLUSTER_CHECK_WAIT_MS}, leaves the last answer standing (false before
 * any count has been made), so a slow control database cannot take a process
 * out of rotation that it would not have before. Concurrent callers share one
 * listing.
 */
export async function clusterGuardTripped(): Promise<boolean> {
  if (fleetId() !== null) return false
  if (clusterCheck === null || Date.now() - clusterCheck.at >= CLUSTER_CHECK_MEMO_MS) {
    clusterCheckInFlight ??= listActiveWorkspaces()
      .then(({ workspaces }) => void noteClusters(clustersOf(workspaces)))
      .catch((err: unknown) => {
        log.warn({ err }, 'could not count registry clusters; keeping the last answer')
      })
      .finally(() => {
        clusterCheckInFlight = null
      })
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      clusterCheckInFlight,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, CLUSTER_CHECK_WAIT_MS)
      }),
    ])
    clearTimeout(timer)
  }
  return (clusterCheck?.clusters ?? 0) > 1
}

/** Test seam: forget the memoised cluster count. */
export function __resetClusterCheckForTests(): void {
  clusterCheck = null
  clusterCheckInFlight = null
}

/**
 * Everything between a hostname and a servable workspace, in one place.
 *
 * The order is the order in `SAAS-HOSTING-STACK.md` §6, and each step can only
 * narrow: registry (is this host claimed, and is the workspace active?) → pool
 * (build or reuse) → fingerprint (is this database really that workspace's?). Only
 * the last variant carries a database handle, so there is no code path from a
 * suspended or unknown host to a connection.
 */
export type WorkspaceAcquisition =
  | { kind: 'ok'; scope: WorkspaceScope }
  | Exclude<WorkspaceLookup, { kind: 'ok' }>
  | { kind: 'refused'; workspaceKey: string; code: string; detail: string }

export async function acquireWorkspaceScope(
  workspace: WorkspaceDescriptor,
  origin: WorkspaceScopeOrigin
): Promise<WorkspaceAcquisition> {
  try {
    const pool = await acquireWorkspacePool(workspace)
    return {
      kind: 'ok',
      scope: createWorkspaceScope({
        workspace,
        db: pool.db,
        sql: pool.sql,
        secrets: pool.secrets,
        origin,
      }),
    }
  } catch (err) {
    // An error with no code of its own that says the database is briefly not
    // there (the query builder's wrapper around a refused connection) gets one,
    // so the request is told when to come back.
    const code =
      (err as { code?: string }).code ??
      (isDatabaseUnavailableError(err) ? DATABASE_UNAVAILABLE_CODE : 'pool_unavailable')
    const detail = errorMessageForLog(err)
    // A workspace below the compatibility floor is the expected state during a
    // rollout, not an incident: it is transient, it is that workspace's alone, and
    // it resolves itself when the migrator reaches it. Logging it at `error`
    // alongside genuine refusals means a routine fleet migration produces one
    // error per request per workspace, which is how an alert channel gets muted.
    const level = code === SCHEMA_FLOOR_REFUSAL_CODE ? 'warn' : 'error'
    log[level]({ workspaceKey: workspace.workspaceKey, code, err }, 'refusing to serve workspace')
    return { kind: 'refused', workspaceKey: workspace.workspaceKey, code, detail }
  }
}

/** Host header → scope, in one call. The request path's entry point. */
export async function acquireScopeForHost(
  hostHeader: string | null,
  origin: WorkspaceScopeOrigin = 'request'
): Promise<WorkspaceAcquisition> {
  const lookup = await lookupWorkspaceByHost(hostHeader)
  if (lookup.kind !== 'ok') return lookup
  return acquireWorkspaceScope(lookup.workspace, origin)
}

/** Workspace id → scope. The background path's entry point. */
export async function acquireScopeForWorkspaceId(
  workspaceKey: string,
  origin: WorkspaceScopeOrigin
): Promise<WorkspaceAcquisition> {
  const lookup = await lookupWorkspaceById(workspaceKey)
  if (lookup.kind !== 'ok') return lookup
  return acquireWorkspaceScope(lookup.workspace, origin)
}
