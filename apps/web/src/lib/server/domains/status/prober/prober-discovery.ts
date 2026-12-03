/**
 * Which workspaces the prober looks in for checked monitors.
 *
 * - **Single database**: the one workspace there is. Its checked monitors are
 *   read straight from the app database when the prober loads them.
 * - **Pooled**: every active workspace in the registry, each asked whether it
 *   has any checked monitor at a low rate, with the answers cached. Most
 *   workspaces have none, so a workspace is asked at most once per
 *   `recheckMs` and at most `checksPerPass` are asked per pass, oldest answer
 *   first. A workspace the prober loads (because it has monitors) refreshes
 *   its own answer, and `invalidate` asks again on the next pass, which is
 *   how a monitor added in a workspace with none is picked up sooner.
 *
 * Dormant workspaces are not skipped: an admin who stopped visiting still
 * expects their monitors checked.
 */
import { logger } from '@/lib/server/logger'
import { SINGLE_WORKSPACE_KEY } from '@/lib/server/workspaces/after-commit'
import { hasProbedMonitors } from './prober-assignments'

const log = logger.child({ component: 'status-prober' })

export interface ProberDiscovery {
  /** Workspaces that may have checked monitors. */
  workspaces(): Promise<string[]>
  /** Whether any workspace has a checked monitor, so a lease is worth holding. */
  hasMonitors(): Promise<boolean>
  /** What a load found, so the cached answer stays current. */
  noteLoaded(workspaceKey: string, monitorCount: number): void
  /** Ask this workspace again on the next pass. */
  invalidate(workspaceKey: string): void
}

export const singleDatabaseDiscovery: ProberDiscovery = {
  async workspaces() {
    return [SINGLE_WORKSPACE_KEY]
  },
  hasMonitors: () => hasProbedMonitors(),
  noteLoaded() {},
  invalidate() {},
}

export interface RegistryDiscoveryDeps {
  /** Every active workspace key in the registry. */
  listWorkspaces: () => Promise<string[]>
  /** Whether a workspace has at least one checked monitor; opens that workspace's scope. */
  hasCheckedMonitors: (workspaceKey: string) => Promise<boolean>
  now?: () => number
  /** How long one answer is trusted. */
  recheckMs?: number
  /** Most workspaces asked in one pass. */
  checksPerPass?: number
  /** How long the registry listing is reused. */
  listTtlMs?: number
}

interface CachedAnswer {
  hasMonitors: boolean
  checkedAt: number
  /** Ask again on the next pass, whatever its age. */
  stale: boolean
}

export function createRegistryDiscovery(deps: RegistryDiscoveryDeps): ProberDiscovery {
  const now = deps.now ?? Date.now
  const recheckMs = deps.recheckMs ?? 10 * 60_000
  const checksPerPass = deps.checksPerPass ?? 20
  const listTtlMs = deps.listTtlMs ?? 60_000
  const answers = new Map<string, CachedAnswer>()
  let listed: string[] = []
  let listedAt = -Infinity

  const discovery: ProberDiscovery = {
    async hasMonitors() {
      return (await discovery.workspaces()).length > 0
    },
    async workspaces() {
      const at = now()
      if (at - listedAt >= listTtlMs) {
        listed = await deps.listWorkspaces()
        listedAt = at
        const present = new Set(listed)
        for (const key of answers.keys()) if (!present.has(key)) answers.delete(key)
      }
      const age = (key: string) => {
        const answer = answers.get(key)
        return !answer || answer.stale ? Infinity : at - answer.checkedAt
      }
      const due = listed
        .filter((key) => {
          const answer = answers.get(key)
          return !answer || answer.stale || at - answer.checkedAt >= recheckMs
        })
        .sort((a, b) => age(b) - age(a))
        .slice(0, checksPerPass)
      for (const key of due) {
        const previous = answers.get(key)
        try {
          answers.set(key, {
            hasMonitors: await deps.hasCheckedMonitors(key),
            checkedAt: now(),
            stale: false,
          })
        } catch (err) {
          // Keep the last answer and try again after the usual wait, so one
          // unreachable workspace is not asked on every pass.
          log.warn({ err, workspaceKey: key }, 'could not ask a workspace for checked monitors')
          answers.set(key, {
            hasMonitors: previous?.hasMonitors ?? false,
            checkedAt: now(),
            stale: false,
          })
        }
      }
      return listed.filter((key) => answers.get(key)?.hasMonitors)
    },
    noteLoaded(workspaceKey, monitorCount) {
      answers.set(workspaceKey, { hasMonitors: monitorCount > 0, checkedAt: now(), stale: false })
    },
    invalidate(workspaceKey) {
      const answer = answers.get(workspaceKey)
      if (answer) answer.stale = true
      listedAt = -Infinity
    },
  }
  return discovery
}
