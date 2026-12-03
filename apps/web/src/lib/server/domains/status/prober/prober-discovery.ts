/**
 * Which workspaces the prober looks in for checked monitors.
 *
 * - **Single database**: the one workspace there is. Its checked monitors are
 *   read straight from the app database when the prober loads them.
 * - **Pooled**: the registry database's monitoring index
 *   (`cp_workspace_monitoring`, `prober-registry.ts`), read at most once per
 *   `refreshMs`. No workspace database is opened to find out whether it has
 *   monitors. Each row carries a `config_revision` that every monitor change
 *   bumps; a refresh that sees a workspace's revision move, or the workspace
 *   join or leave the index, reports it through `onChanged` so the prober
 *   reloads that one workspace. A workspace that could not be loaded is
 *   reported again on the next refresh, so it is retried within 15 s rather
 *   than at the next full re-read.
 *
 * Dormant workspaces are not skipped: an admin who stopped visiting still
 * expects their monitors checked.
 */
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { hasProbedMonitors } from './prober-assignments'
import type { WorkspaceMonitoringRow } from './prober-registry'

/** How often a pooled prober reads the monitoring index. */
export const INDEX_REFRESH_MS = 15_000

export interface ProberDiscovery {
  /** Workspaces that may have checked monitors. */
  workspaces(): Promise<string[]>
  /** Whether any workspace has a checked monitor, so a lease is worth holding. */
  hasMonitors(): Promise<boolean>
  /** A workspace could not be loaded; ask for it again soon. */
  noteLoadFailed?(workspaceKey: string): void
}

export const singleDatabaseDiscovery: ProberDiscovery = {
  async workspaces() {
    return [SINGLE_WORKSPACE_KEY]
  },
  hasMonitors: () => hasProbedMonitors(),
}

export interface IndexDiscoveryDeps {
  /** The monitoring index: active workspaces with a checked monitor. */
  list: () => Promise<WorkspaceMonitoringRow[]>
  /** A workspace whose revision moved, or that joined or left the index. */
  onChanged: (workspaceKey: string) => void
  now?: () => number
  refreshMs?: number
}

export interface IndexDiscovery extends ProberDiscovery {
  /** Read the index now (at most one read at a time). */
  refresh(): Promise<void>
}

export function createIndexDiscovery(deps: IndexDiscoveryDeps): IndexDiscovery {
  const now = deps.now ?? Date.now
  const refreshMs = deps.refreshMs ?? INDEX_REFRESH_MS
  let revisions: Map<string, number> | null = null
  let readAt = -Infinity
  let reading: Promise<void> | null = null
  const failed = new Set<string>()

  async function read(): Promise<void> {
    const next = new Map((await deps.list()).map((r) => [r.workspaceKey, r.configRevision]))
    const previous = revisions
    revisions = next
    readAt = now()
    const retry = [...failed]
    failed.clear()
    const changed = new Set(retry.filter((key) => next.has(key)))
    // The first read is what the prober loads in full once it holds a shard.
    if (previous) {
      for (const [key, revision] of next) if (previous.get(key) !== revision) changed.add(key)
      for (const key of previous.keys()) if (!next.has(key)) changed.add(key)
    }
    for (const key of changed) deps.onChanged(key)
  }

  function refresh(): Promise<void> {
    reading ??= read().finally(() => {
      reading = null
    })
    return reading
  }

  async function current(): Promise<string[]> {
    if (!revisions || now() - readAt >= refreshMs) await refresh()
    return [...(revisions ?? new Map()).keys()]
  }

  return {
    refresh,
    workspaces: current,
    hasMonitors: async () => (await current()).length > 0,
    noteLoadFailed: (key) => void failed.add(key),
  }
}
