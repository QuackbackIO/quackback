/**
 * Where this deployment keeps the prober's state, for the in-process
 * backend: the app database on a single-database install, the registry
 * database (and each workspace's own database for the fence) when pooled.
 *
 * Both a prober running in this process (`index.ts`) and the HTTP interface
 * a prober elsewhere calls (`prober-api.ts`) build their backends on it.
 */
import { config } from '@/lib/server/config'
import { db, eq, statusMonitorSources } from '@/lib/server/db'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { withWorkspaceScopeById } from '@/lib/server/workspaces/fleet'
import { singleDatabaseSourceRegistry, type MonitorSourceRegistry } from '../status.monitor-sources'
import { hasProbedMonitors } from './prober-assignments'
import { createDatabaseLeaseStore, type ProberLeaseStore } from './prober-lease'
import {
  createRegistryLeaseStore,
  createRegistrySourceRegistry,
  listMonitoredWorkspaces,
  registrySourceKey,
  type SourceKeyRow,
  type WorkspaceMonitoringRow,
} from './prober-registry'

export interface LocalProberState {
  pooled: boolean
  leaseStore: ProberLeaseStore
  registry: MonitorSourceRegistry
  /** Run `fn` inside the workspace's scope. */
  scoped: <T>(workspaceKey: string, fn: () => Promise<T>) => Promise<T>
  /** A source's key hash and whether it may use the HTTP interface. */
  sourceKey(sourceId: string): Promise<SourceKeyRow | null>
  /**
   * The workspaces with a checked monitor, each with a revision that moves
   * when its monitors change (pooled). A single database has one workspace
   * and no revision: 0.
   */
  listWorkspaces(): Promise<WorkspaceMonitoringRow[]>
}

/** A single-database deployment's: everything in the app database. */
export const singleDatabaseProberState: LocalProberState = {
  pooled: false,
  leaseStore: createDatabaseLeaseStore({ stampWorkspaceKey: SINGLE_WORKSPACE_KEY }),
  registry: singleDatabaseSourceRegistry,
  scoped: (_key, fn) => fn(),
  async sourceKey(sourceId) {
    const [row] = await db
      .select({
        keyHash: statusMonitorSources.keyHash,
        enabled: statusMonitorSources.enabled,
        kind: statusMonitorSources.kind,
      })
      .from(statusMonitorSources)
      .where(eq(statusMonitorSources.id, sourceId))
    return row ?? null
  },
  async listWorkspaces() {
    return (await hasProbedMonitors())
      ? [{ workspaceKey: SINGLE_WORKSPACE_KEY, configRevision: 0 }]
      : []
  },
}

let pooledState: LocalProberState | null = null

function pooled(): LocalProberState {
  pooledState ??= {
    pooled: true,
    leaseStore: createRegistryLeaseStore(),
    registry: createRegistrySourceRegistry(),
    scoped: (key, fn) => withWorkspaceScopeById(key, 'sweep', fn),
    sourceKey: (sourceId) => registrySourceKey(sourceId),
    listWorkspaces: () => listMonitoredWorkspaces(),
  }
  return pooledState
}

/** This deployment's prober state. */
export function localProberState(): LocalProberState {
  return config.isPooledTenancy ? pooled() : singleDatabaseProberState
}
