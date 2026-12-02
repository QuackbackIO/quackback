/**
 * Starting and stopping the prober in this process. `startup.ts` calls these
 * when `shouldRunProber()` says this process runs it.
 *
 * - `QUACKBACK_PROBER_SOURCE`: the source this prober checks for, a row in
 *   `status_monitor_sources`. Default `builtin`.
 * - `QUACKBACK_MONITOR_CANARY_URLS`, `QUACKBACK_MONITOR_CANARY_INTERVAL`: the
 *   circuit breaker's canaries (`prober-breaker.ts`). None by default.
 *
 * A single-database deployment keeps its leases in the app database and
 * starts here. A pooled deployment keeps leases in the registry database
 * behind a registry `ProberLeaseStore`; without one, a pooled process logs
 * that and checks nothing rather than leasing per workspace, which would
 * renew a lease in every workspace database every 10 s.
 */
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { config } from '@/lib/server/config'
import { logger } from '@/lib/server/logger'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { listActiveWorkspaces } from '@/lib/server/workspaces/registry'
import { withWorkspaceScopeById } from '@/lib/server/workspaces/fleet'
import { hasProbedMonitors } from './prober-assignments'
import { createInProcessBackend } from './prober-backend'
import { canaryConfig } from './prober-breaker'
import {
  createRegistryDiscovery,
  singleDatabaseDiscovery,
  type ProberDiscovery,
} from './prober-discovery'
import { createDatabaseLeaseStore } from './prober-lease'
import { ProberRuntime } from './prober-runtime'

const log = logger.child({ component: 'status-prober' })

export const DEFAULT_PROBER_SOURCE = 'builtin'

export function proberSourceId(env: NodeJS.ProcessEnv = process.env): string {
  return env.QUACKBACK_PROBER_SOURCE?.trim() || DEFAULT_PROBER_SOURCE
}

/** Discovery over the registry's active workspaces, for a pooled deployment. */
export function createFleetDiscovery(): ProberDiscovery {
  return createRegistryDiscovery({
    listWorkspaces: async () =>
      (await listActiveWorkspaces()).workspaces.map((w) => w.workspaceKey),
    hasCheckedMonitors: (key) => withWorkspaceScopeById(key, 'sweep', () => hasProbedMonitors()),
  })
}

let runtime: ProberRuntime | null = null

export function startProber(): void {
  if (runtime) return
  if (config.isPooledTenancy) {
    log.warn(
      'monitor checks are not started: a pooled deployment keeps prober leases in the ' +
        'registry database, and no registry lease store is configured'
    )
    return
  }
  const sourceId = proberSourceId()
  const owner = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`
  runtime = new ProberRuntime({
    backend: createInProcessBackend({
      sourceId,
      owner,
      leaseStore: createDatabaseLeaseStore({ stampWorkspaceKey: SINGLE_WORKSPACE_KEY }),
      discovery: singleDatabaseDiscovery,
      scoped: (_key, fn) => fn(),
    }),
    breaker: { canaries: canaryConfig() },
  })
  runtime.start()
}

/** Release the leases, then stop. Safe to call when the prober never started. */
export async function stopProber(): Promise<void> {
  const current = runtime
  runtime = null
  await current?.stop()
}

/** Re-read one workspace's monitors now. No-op when the prober is not running here. */
export async function reloadProberWorkspace(workspaceKey: string): Promise<void> {
  await runtime?.reloadWorkspace(workspaceKey)
}
