/**
 * Starting and stopping the prober in this process. `startup.ts` calls these
 * when `shouldRunProber()` says this process runs it.
 *
 * - `QUACKBACK_PROBER_SOURCE`: the source this prober checks for, a row in
 *   `status_monitor_sources` (single database) or `cp_monitor_sources`
 *   (pooled). Default `builtin`.
 * - `QUACKBACK_MONITOR_CANARY_URLS`, `QUACKBACK_MONITOR_CANARY_INTERVAL`: the
 *   circuit breaker's canaries (`prober-breaker.ts`). None by default.
 *
 * The running prober also answers the unattended post guard's fresh checks
 * (`prober-verify.ts`): in process through `verifyInProcess`, and through
 * the source's row every `FRESH_CHECK_POLL_MS`.
 *
 * A single-database deployment keeps its sources, leases and epochs in the
 * app database and starts at once. A pooled deployment keeps them in the
 * registry database (`prober-registry.ts`) and finds its workspaces in the
 * monitoring index there. It checks first that the registry tables exist;
 * when they do not, it logs that once and checks nothing until the registry
 * migration has run and the process restarts.
 */
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { config } from '@/lib/server/config'
import { e2eMonitorClock } from '@/lib/server/e2e-harness/monitors'
import { logger } from '@/lib/server/logger'
import { SINGLE_WORKSPACE_KEY, afterCommit } from '@/lib/server/workspaces/after-commit'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { withWorkspaceScopeById } from '@/lib/server/workspaces/fleet'
import { createInProcessBackend, type ProberBackend } from './prober-backend'
import { canaryConfig } from './prober-breaker'
import {
  createIndexDiscovery,
  INDEX_REFRESH_MS,
  singleDatabaseDiscovery,
  type IndexDiscovery,
} from './prober-discovery'
import { createDatabaseLeaseStore } from './prober-lease'
import { FRESH_CHECK_POLL_MS, type FreshCheckAnswer } from './prober-fresh-check'
import { FreshCheckResponder, verifyNow } from './prober-verify'
import {
  createRegistryLeaseStore,
  createRegistrySourceRegistry,
  listMonitoredWorkspaces,
  missingProberRegistryTables,
} from './prober-registry'
import { ProberRuntime } from './prober-runtime'

const log = logger.child({ component: 'status-prober' })

export const DEFAULT_PROBER_SOURCE = 'builtin'

/**
 * How often a pooled prober re-reads every leased workspace in full. Edits
 * reach it through the monitoring index within `INDEX_REFRESH_MS`; this is the
 * backstop for anything the index cannot see, such as a plan change.
 */
export const POOLED_FULL_RELOAD_MS = 10 * 60_000

/** How long a pooled prober waits to check the registry again when it could not reach it. */
const PREFLIGHT_RETRY_MS = 60_000

/** The e2e harness's shorter re-read of monitors, when its gate is open. */
function reloadOverride(): { reloadMs?: number } {
  const ms = e2eMonitorClock('proberReloadMs')
  return ms === null ? {} : { reloadMs: ms }
}

export function proberSourceId(env: NodeJS.ProcessEnv = process.env): string {
  return env.QUACKBACK_PROBER_SOURCE?.trim() || DEFAULT_PROBER_SOURCE
}

function proberOwner(): string {
  return `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`
}

let runtime: ProberRuntime | null = null
/** The source the running prober checks for. */
let runtimeSourceId: string | null = null
let indexTimer: ReturnType<typeof setInterval> | null = null
let freshCheckTimer: ReturnType<typeof setInterval> | null = null
let preflightTimer: ReturnType<typeof setTimeout> | null = null
/** Bumped by every start and stop, so a preflight that lands after a stop starts nothing. */
let generation = 0
let started = false

export function startProber(): void {
  if (started) return
  started = true
  generation++
  if (config.isPooledTenancy) {
    void startPooled(generation)
    return
  }
  const backend = createInProcessBackend({
    sourceId: proberSourceId(),
    owner: proberOwner(),
    leaseStore: createDatabaseLeaseStore({ stampWorkspaceKey: SINGLE_WORKSPACE_KEY }),
    discovery: singleDatabaseDiscovery,
    scoped: (_key, fn) => fn(),
  })
  runtimeSourceId = backend.sourceId
  runtime = new ProberRuntime({
    backend,
    breaker: { canaries: canaryConfig() },
    ...reloadOverride(),
  })
  runtime.start()
  answerFreshChecks(runtime, backend)
}

/** Answer fresh check requests on the source's rows while `current` runs. */
function answerFreshChecks(current: ProberRuntime, backend: ProberBackend): void {
  const responder = new FreshCheckResponder(current, backend)
  freshCheckTimer = setInterval(() => {
    responder.poll().catch((err) => log.warn({ err }, 'could not answer fresh checks'))
  }, FRESH_CHECK_POLL_MS)
  freshCheckTimer.unref?.()
}

async function startPooled(attempt: number): Promise<void> {
  preflightTimer = null
  let missing: string[]
  try {
    missing = await missingProberRegistryTables()
  } catch (err) {
    if (attempt !== generation) return
    log.warn({ err }, 'could not reach the registry database; monitor checks start once it answers')
    preflightTimer = setTimeout(() => void startPooled(attempt), PREFLIGHT_RETRY_MS)
    preflightTimer.unref?.()
    return
  }
  if (attempt !== generation) return
  if (missing.length > 0) {
    log.error(
      { missing },
      'monitor checks are not started: the registry database lacks the prober tables; ' +
        'run the registry database migration, then restart this process'
    )
    return
  }

  const discovery: IndexDiscovery = createIndexDiscovery({
    list: () => listMonitoredWorkspaces(),
    onChanged: (key) => void runtime?.reloadWorkspace(key),
  })
  const backend = createInProcessBackend({
    sourceId: proberSourceId(),
    owner: proberOwner(),
    leaseStore: createRegistryLeaseStore(),
    registry: createRegistrySourceRegistry(),
    discovery,
    scoped: (key, fn) => withWorkspaceScopeById(key, 'sweep', fn),
  })
  runtimeSourceId = backend.sourceId
  runtime = new ProberRuntime({
    backend,
    breaker: { canaries: canaryConfig() },
    reloadMs: POOLED_FULL_RELOAD_MS,
  })
  runtime.start()
  answerFreshChecks(runtime, backend)
  indexTimer = setInterval(() => {
    discovery.refresh().catch((err) => log.warn({ err }, 'could not read the monitoring index'))
  }, INDEX_REFRESH_MS)
  indexTimer.unref?.()
}

/** Release the leases, then stop. Safe to call when the prober never started. */
export async function stopProber(): Promise<void> {
  started = false
  generation++
  if (preflightTimer) clearTimeout(preflightTimer)
  if (indexTimer) clearInterval(indexTimer)
  if (freshCheckTimer) clearInterval(freshCheckTimer)
  preflightTimer = null
  indexTimer = null
  freshCheckTimer = null
  const current = runtime
  runtime = null
  runtimeSourceId = null
  await current?.stop()
}

/** Re-read one workspace's monitors now. No-op when the prober is not running here. */
export async function reloadProberWorkspace(workspaceKey: string): Promise<void> {
  await runtime?.reloadWorkspace(workspaceKey)
}

/**
 * One fresh check by this process's prober, for the unattended post guard
 * (`prober-fresh-check.ts`). Null when no prober runs here, it checks for
 * another source than the one asked (each source's check leaves from its own
 * prober's addresses), or it does not hold the workspace's shard live: the
 * sweep then asks through the source's row.
 */
export async function verifyInProcess(
  workspaceKey: string,
  componentId: string,
  configRevision: number,
  sourceId: string
): Promise<FreshCheckAnswer | null> {
  if (!runtime || sourceId !== runtimeSourceId) return null
  return verifyNow(runtime, workspaceKey, componentId, configRevision)
}

/**
 * Once the current transaction commits, re-read the current workspace's
 * monitors in this process's prober (no-op without one), so an edit, pause
 * or delete stops the old check at once. A prober elsewhere reads it on its
 * next reload.
 */
export async function reloadProberAfterCommit(): Promise<void> {
  const workspaceKey = getCurrentWorkspace()?.workspaceKey ?? SINGLE_WORKSPACE_KEY
  await afterCommit(() => {
    reloadProberWorkspace(workspaceKey).catch((err) =>
      log.warn({ err }, 'could not reload the prober after a monitor change')
    )
  })
}
