/**
 * This process's lease on the database, and its app-floor check.
 *
 * A serving process on a single-database install writes a row to
 * `server_instances` when it starts and renews it every 30 seconds
 * (`@quackback/db/upgrade-state`). The same tick reads the database's
 * `min_app_version`, and a build below it exits instead of serving.
 *
 * ## The order is a contract
 *
 * Each tick writes the lease first and reads the floor second. A later upgrade
 * step will remove schema only when no live lease names a build older than the
 * one that stopped needing it. Asked the other way round, a server could read
 * "no floor", the upgrade could see "no old lease" and raise the floor, and the
 * server would then register and serve: both checks passed and both were wrong.
 * Lease first means a server that is about to pass is already visible.
 *
 * ## Only a verdict stops a server
 *
 * The process exits when the database says its floor is above this build, and
 * for no other reason. A database that did not answer, or that has not run the
 * migration that creates these tables (`SKIP_MIGRATIONS=true` with the
 * migration job still to come), is logged and tried again on the next tick.
 *
 * ## Not under pooled tenancy
 *
 * A pooled replica serves many workspace databases, and a workspace database
 * suspends only when it has no connections. A heartbeat into each one would
 * keep every idle workspace awake, so a pooled replica takes no lease at all.
 * It reads the floor once per pool, at checkout
 * (`workspaces/pool-cache.ts`), on a connection that checkout has already
 * opened. What tells a pooled fleet that no older replica is serving is the
 * control plane's record of which build each service runs, not rows in
 * workspace databases.
 */
import { randomUUID } from 'node:crypto'
import { config } from '@/lib/server/config'
import {
  APP_VERSION,
  AppBelowFloorError,
  INSTANCE_LEASE_RENEW_SECONDS,
  db,
  evaluateAppFloor,
  readMinAppVersion,
  recordServedVersion,
  releaseInstanceLease,
  upsertInstanceLease,
  type UpgradeStateReader,
} from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { getProcessRole } from '@/lib/server/process-role'

const log = logger.child({ component: 'instance-lease' })

/** How long a request waits for the first floor check before it goes ahead. */
const FIRST_CHECK_WAIT_MS = 5_000

export interface InstanceLeaseDeps {
  reader: UpgradeStateReader
  instanceId: string
  appVersion: string
  role: string
  renewMs: number
  exit: (code: number) => void
  ops: {
    upsertInstanceLease: typeof upsertInstanceLease
    readMinAppVersion: typeof readMinAppVersion
    recordServedVersion: typeof recordServedVersion
    releaseInstanceLease: typeof releaseInstanceLease
  }
}

interface Running {
  deps: InstanceLeaseDeps
  timer: ReturnType<typeof setInterval>
  /** Set once the served version is on record, so later ticks skip it. */
  served: { recorded: boolean }
  firstTick: Promise<void>
  /** `firstTick`, or the wait limit, whichever comes first. Built once. */
  settled: Promise<void>
  /** True once `settled` has resolved, so later requests wait on nothing. */
  isSettled: boolean
}

let running: Running | null = null

function defaultDeps(): InstanceLeaseDeps {
  return {
    reader: db,
    instanceId: randomUUID(),
    appVersion: APP_VERSION,
    role: getProcessRole(),
    renewMs: INSTANCE_LEASE_RENEW_SECONDS * 1000,
    exit: (code) => process.exit(code),
    ops: { upsertInstanceLease, readMinAppVersion, recordServedVersion, releaseInstanceLease },
  }
}

/**
 * One tick: write the lease, read the floor, and on the first success record
 * that this build served.
 */
export async function leaseTick(
  deps: InstanceLeaseDeps,
  served: { recorded: boolean } = { recorded: false }
): Promise<'ok' | 'refused' | 'failed'> {
  const { reader, instanceId, appVersion, role, ops } = deps

  let registered = false
  try {
    registered = await ops.upsertInstanceLease(reader, { instanceId, appVersion, role })
  } catch (err) {
    log.warn({ err, instanceId }, 'could not write the instance lease; trying again next tick')
  }

  let minAppVersion: string | null
  try {
    minAppVersion = await ops.readMinAppVersion(reader)
  } catch (err) {
    log.warn({ err, instanceId }, 'could not read the app floor; trying again next tick')
    return 'failed'
  }

  if (!evaluateAppFloor(appVersion, minAppVersion).ok) {
    const refusal = new AppBelowFloorError(appVersion, minAppVersion!)
    log.fatal(
      { code: refusal.code, appVersion, minAppVersion, instanceId },
      `REFUSING TO SERVE: ${refusal.message}`
    )
    // A process that is not going to serve must not go on vouching that it is.
    await ops.releaseInstanceLease(reader, instanceId).catch(() => {})
    deps.exit(1)
    return 'refused'
  }

  if (registered && !served.recorded) {
    try {
      await ops.recordServedVersion(reader, appVersion)
      served.recorded = true
    } catch (err) {
      log.warn({ err, appVersion }, 'could not record the served version; trying again next tick')
    }
  }
  return 'ok'
}

/**
 * Take the lease and start renewing it. Resolves when the first tick has
 * settled; never rejects. A no-op under pooled tenancy and when already
 * started.
 */
export async function startInstanceLease(overrides?: InstanceLeaseDeps): Promise<void> {
  if (config.isPooledTenancy || running) return
  let resolveFirst!: () => void
  const firstTick = new Promise<void>((resolve) => (resolveFirst = resolve))
  const served = { recorded: false }
  // Claimed before the first await, so a second caller cannot start a second lease.
  const state: Running = {
    deps: undefined as unknown as InstanceLeaseDeps,
    timer: undefined as unknown as ReturnType<typeof setInterval>,
    served,
    firstTick,
    settled: Promise.resolve(),
    isSettled: false,
  }
  // One bounded wait for the whole process, not one timer per request.
  let limit: ReturnType<typeof setTimeout> | undefined
  state.settled = Promise.race([
    firstTick,
    new Promise<void>((resolve) => {
      limit = setTimeout(resolve, FIRST_CHECK_WAIT_MS)
      limit.unref?.()
    }),
  ]).then(() => {
    state.isSettled = true
    if (limit) clearTimeout(limit)
  })
  running = state
  try {
    const deps = overrides ?? defaultDeps()
    state.deps = deps
    const tick = () =>
      leaseTick(deps, served).catch((err) => {
        log.warn({ err }, 'instance lease tick failed')
        return 'failed' as const
      })
    state.timer = setInterval(() => void tick(), deps.renewMs)
    // The lease must never be what keeps a draining process alive.
    state.timer.unref?.()
    await tick()
  } catch (err) {
    log.warn({ err }, 'could not start the instance lease')
  } finally {
    resolveFirst()
  }
}

/**
 * Resolves once the first floor check has an answer, or after a short limit.
 * The request handler waits on it, so a build below the floor exits before it
 * serves anything, and a database that is slow to answer delays the first
 * requests by seconds rather than holding them.
 */
export function instanceLeaseSettled(): Promise<void> {
  if (!running || running.isSettled) return Promise.resolve()
  return running.settled
}

/**
 * Resolves when the first tick has an answer, with no limit. Background work
 * (backfills, the job worker, the sweeps) starts after it, so a build below
 * the floor exits before any of it writes. A tick that could not reach the
 * database still resolves: that work needs the database too, and only a
 * verdict stops a server.
 */
export function instanceLeaseFirstTick(): Promise<void> {
  return running ? running.firstTick : Promise.resolve()
}

/** Stop renewing and give the lease up. Best effort: an expired lease says the same thing later. */
export async function stopInstanceLease(): Promise<void> {
  const state = running
  if (!state) return
  running = null
  if (state.timer) clearInterval(state.timer)
  if (!state.deps) return
  await state.deps.ops
    .releaseInstanceLease(state.deps.reader, state.deps.instanceId)
    .catch((err) => log.debug({ err }, 'could not release the instance lease'))
}

/** Test seam: stop the timer without touching a database. */
export async function __resetInstanceLeaseForTests(): Promise<void> {
  if (running?.timer) clearInterval(running.timer)
  running = null
}
