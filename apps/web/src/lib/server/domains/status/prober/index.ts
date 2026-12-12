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
 * - `QUACKBACK_PROBER_API_URL`, `QUACKBACK_PROBER_KEY`: a prober in another
 *   place (with `QUACKBACK_ROLE=prober`). It has no database and talks to the
 *   app over HTTP (`prober-http-backend.ts`) with the source's key; see
 *   `prober-api.ts` for what the app checks. A client certificate for mutual
 *   TLS comes from `QUACKBACK_PROBER_TLS_CERT`, `_KEY` and `_CA`.
 *
 * A single-database deployment keeps its sources, leases and epochs in the
 * app database and starts at once. A pooled deployment keeps them in the
 * registry database (`prober-registry.ts`) and finds its workspaces in the
 * monitoring index there. It checks first that the registry tables exist;
 * when they do not, it logs that once and checks nothing until the registry
 * migration has run and the process restarts. A prober in another place
 * first asks the app who it is; while the app refuses its key or cannot be
 * reached, it logs that and asks again every minute.
 */
import { hostname } from 'node:os'
import { randomUUID } from 'node:crypto'
import { config } from '@/lib/server/config'
import { e2eMonitorClock } from '@/lib/server/e2e-harness/monitors'
import { logger } from '@/lib/server/logger'
import { SINGLE_WORKSPACE_KEY, afterCommit } from '@/lib/server/workspaces/after-commit'
import { getCurrentWorkspace } from '@/lib/server/workspaces/workspace-context'
import { createInProcessBackend, type ProberBackend } from './prober-backend'
import { createHttpBackend, ProberApiError, proberClientTls } from './prober-http-backend'
import { localProberState } from './prober-local'
import { canaryConfig } from './prober-breaker'
import {
  createIndexDiscovery,
  INDEX_REFRESH_MS,
  singleDatabaseDiscovery,
  type IndexDiscovery,
} from './prober-discovery'
import { FRESH_CHECK_POLL_MS, type FreshCheckAnswer } from './prober-fresh-check'
import { FreshCheckResponder, verifyNow } from './prober-verify'
import { listMonitoredWorkspaces, missingProberRegistryTables } from './prober-registry'
import { setProberRefused } from './prober-status'
export { proberStatus } from './prober-status'
import { ProberRuntime, RELOAD_MS } from './prober-runtime'

const log = logger.child({ component: 'status-prober' })

export const DEFAULT_PROBER_SOURCE = 'builtin'

/**
 * How often a pooled prober re-reads every leased workspace in full. Edits
 * reach it through the monitoring index within `INDEX_REFRESH_MS`; this is the
 * backstop for anything the index cannot see, such as a plan change.
 */
export const POOLED_FULL_RELOAD_MS = 10 * 60_000

/** How long a prober waits to check the registry (or the app) again when it could not. */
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

/** The app's URL and this source's key, for a prober in another place; null otherwise. */
export function remoteProberSettings(
  env: NodeJS.ProcessEnv = process.env
): { apiUrl: string; key: string } | null {
  const apiUrl = env.QUACKBACK_PROBER_API_URL?.trim()
  const key = env.QUACKBACK_PROBER_KEY?.trim()
  return apiUrl && key ? { apiUrl, key } : null
}

export function startProber(): void {
  if (started) return
  started = true
  generation++
  const remote = remoteProberSettings()
  if (remote) {
    void startRemote(generation, remote)
    return
  }
  if (config.isPooledTenancy) {
    void startPooled(generation)
    return
  }
  const state = localProberState()
  const backend = createInProcessBackend({
    sourceId: proberSourceId(),
    owner: proberOwner(),
    leaseStore: state.leaseStore,
    registry: state.registry,
    discovery: singleDatabaseDiscovery,
    scoped: state.scoped,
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
    // Logged every time, so a fleet missing the migration is never silent; and
    // retried, so the prober starts once the migration has run. Readiness only
    // reports it: monitor checks stopping must not take the web tier down.
    setProberRefused(missing)
    log.error(
      { missing },
      'monitor checks are not started: the registry database lacks the prober tables; ' +
        'run the registry database migration (checked again every minute)'
    )
    preflightTimer = setTimeout(() => void startPooled(attempt), PREFLIGHT_RETRY_MS)
    preflightTimer.unref?.()
    return
  }
  setProberRefused(null)

  const discovery: IndexDiscovery = createIndexDiscovery({
    list: () => listMonitoredWorkspaces(),
    onChanged: (key) => void runtime?.reloadWorkspace(key),
  })
  const state = localProberState()
  const backend = createInProcessBackend({
    sourceId: proberSourceId(),
    owner: proberOwner(),
    leaseStore: state.leaseStore,
    registry: state.registry,
    discovery,
    scoped: state.scoped,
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

/**
 * A prober in another place: ask the app who this source is (which also
 * proves the key), then run the same runtime over the HTTP backend. On a
 * pooled app it reloads a workspace when the app's monitoring index says it
 * changed, and re-reads everything every `POOLED_FULL_RELOAD_MS`; on a
 * single-database app it re-reads every `RELOAD_MS`, as a local prober does.
 */
async function startRemote(attempt: number, remote: { apiUrl: string; key: string }) {
  preflightTimer = null
  let backend
  try {
    backend = createHttpBackend({
      apiUrl: remote.apiUrl,
      key: remote.key,
      sourceId: proberSourceId(),
      owner: proberOwner(),
      tls: proberClientTls(),
    })
  } catch (err) {
    log.error({ err }, 'monitor checks are not started: the prober API settings are not usable')
    return
  }
  let pooled: boolean
  try {
    pooled = (await backend.workspaces()).pooled
  } catch (err) {
    if (attempt !== generation) return
    const refused = err instanceof ProberApiError && (err.status === 401 || err.status === 403)
    log[refused ? 'error' : 'warn'](
      { err, sourceId: backend.sourceId },
      refused
        ? 'the app refused this prober: check QUACKBACK_PROBER_SOURCE, QUACKBACK_PROBER_KEY ' +
            "and the source row's key_hash"
        : 'could not reach the app; monitor checks start once it answers'
    )
    preflightTimer = setTimeout(() => void startRemote(attempt, remote), PREFLIGHT_RETRY_MS)
    preflightTimer.unref?.()
    return
  }
  if (attempt !== generation) return

  runtime = new ProberRuntime({
    backend,
    breaker: { canaries: canaryConfig() },
    reloadMs: pooled ? POOLED_FULL_RELOAD_MS : RELOAD_MS,
    ...reloadOverride(),
  })
  runtime.start()
  answerFreshChecks(runtime, backend)
  if (pooled) {
    const http = backend
    const discovery = createIndexDiscovery({
      list: async () => (await http.workspaces()).workspaces,
      onChanged: (key) => void runtime?.reloadWorkspace(key),
    })
    indexTimer = setInterval(() => {
      discovery.refresh().catch((err) => log.warn({ err }, 'could not read the monitoring index'))
    }, INDEX_REFRESH_MS)
    indexTimer.unref?.()
  }
  log.info({ sourceId: backend.sourceId, pooled }, 'prober started against the app over HTTP')
}

/** Release the leases, then stop. Safe to call when the prober never started. */
export async function stopProber(): Promise<void> {
  started = false
  setProberRefused(null)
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
