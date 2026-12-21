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
 *
 * ## One tick at a time, and nothing after the release
 *
 * The next tick is armed only when the last one has finished, so a slow
 * database never has two ticks in flight. Giving the lease up (at shutdown,
 * after a one-shot cron job, or on a refusal) first stops the loop and waits
 * for the tick in flight (for up to five seconds), so the DELETE is the last
 * statement this process sends for its lease: a renewal that landed after it
 * would bring the row back for a full lease period, vouching for a process
 * that is gone.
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
import { __resetStartupGateForTests, isShuttingDown } from './startup-gate'

const log = logger.child({ component: 'instance-lease' })

/**
 * How long giving the lease up waits: first for a tick that is still in
 * flight, then for its own delete. A database that has stopped answering must
 * not hold shutdown to its hard limit, or keep a finished cron job from
 * exiting. Past the first wait the release is sent anyway; past the second the
 * process moves on, and the lease expiring says the same thing a little later.
 */
const STOP_WAIT_MS = 5_000

/** Resolves with `work`, or after `ms`, whichever comes first. Never rejects. */
async function settledWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let limit: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    work.then(
      () => {},
      () => {}
    ),
    new Promise<void>((resolve) => {
      limit = setTimeout(resolve, ms)
      limit.unref?.()
    }),
  ])
  if (limit) clearTimeout(limit)
}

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

export type LeaseTickOutcome = 'ok' | 'refused' | 'failed' | 'stopped'

interface Running {
  deps: InstanceLeaseDeps | null
  /** The wait before the next tick. Null while a tick is in flight. */
  timer: ReturnType<typeof setTimeout> | null
  /** Set once the served version is on record, so later ticks skip it. */
  served: { recorded: boolean }
  /** The tick in flight, if any. Never rejects. */
  inFlight: Promise<LeaseTickOutcome> | null
  /** Set when the lease is being given up: no tick starts and none writes. */
  stopped: boolean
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
 *
 * `isStopped` is asked before each write. Once it answers true the tick sends
 * nothing more and returns `'stopped'`: whoever stopped it is about to delete
 * the lease, and that delete must be the last word.
 */
export async function leaseTick(
  deps: InstanceLeaseDeps,
  served: { recorded: boolean } = { recorded: false },
  isStopped: () => boolean = () => false
): Promise<LeaseTickOutcome> {
  const { reader, instanceId, appVersion, role, ops } = deps

  if (isStopped()) return 'stopped'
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
  // Shutdown began while this tick was asking. It releases the lease itself,
  // and the process is on its way out whatever the floor says.
  if (isStopped()) return 'stopped'

  if (!evaluateAppFloor(appVersion, minAppVersion).ok) {
    const refusal = new AppBelowFloorError(appVersion, minAppVersion!)
    log.fatal(
      { code: refusal.code, appVersion, minAppVersion, instanceId },
      `REFUSING TO SERVE: ${refusal.message}`
    )
    // A process that is not going to serve must not go on vouching that it is.
    // This is the tick's last statement: the caller arms no tick after it.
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
 * Run one tick, and arm the next only when it has finished. A tick that takes
 * longer than the renewal period therefore delays the next one instead of
 * running beside it. A refusal ends the loop: the release it sent stays the
 * last write even where `exit` returns.
 */
async function runTick(state: Running, deps: InstanceLeaseDeps): Promise<void> {
  if (state.stopped) return
  state.timer = null
  const tick = leaseTick(deps, state.served, () => state.stopped).catch((err) => {
    log.warn({ err }, 'instance lease tick failed')
    return 'failed' as const
  })
  state.inFlight = tick
  const outcome = await tick
  state.inFlight = null
  if (outcome === 'refused') state.stopped = true
  if (state.stopped) return
  state.timer = setTimeout(() => void runTick(state, deps), deps.renewMs)
  // The lease must never be what keeps a draining process alive.
  state.timer.unref?.()
}

/**
 * Take the lease and start renewing it. Resolves when the first tick has
 * settled, with no limit, and never rejects: startup chains its background
 * work (backfills, the job worker, the sweeps) on it, so a build below the
 * floor exits before any of that writes. A tick that could not reach the
 * database still resolves: that work needs the database too, and only a
 * verdict stops a server. A no-op under pooled tenancy, when already started,
 * and once shutdown has begun (the shutdown that would release the lease has
 * already looked for one and found none).
 *
 * Startup registers the returned promise with the startup gate, which is what
 * the request handler waits on (`armFirstFloorCheck` in `startup-gate.ts`).
 */
export async function startInstanceLease(overrides?: InstanceLeaseDeps): Promise<void> {
  if (config.isPooledTenancy || running || isShuttingDown()) return
  // Claimed before the first await, so a second caller cannot start a second lease.
  const state: Running = {
    deps: null,
    timer: null,
    served: { recorded: false },
    inFlight: null,
    stopped: false,
  }
  running = state
  try {
    const deps = overrides ?? defaultDeps()
    state.deps = deps
    await runTick(state, deps)
  } catch (err) {
    log.warn({ err }, 'could not start the instance lease')
  }
}

/**
 * Stop renewing and give the lease up. Waits for a tick in flight first, so
 * that its renewal does not land after the delete and bring the row back. Both
 * waits are bounded, so this is best effort: a renewal that is still
 * unanswered after the limit can land late, and an expired lease then says the
 * same thing 90 seconds later.
 */
export async function stopInstanceLease(): Promise<void> {
  const state = running
  if (!state) return
  running = null
  state.stopped = true
  if (state.timer) clearTimeout(state.timer)
  state.timer = null
  if (state.inFlight) await settledWithin(state.inFlight, STOP_WAIT_MS)
  if (!state.deps) return
  const { ops, reader, instanceId } = state.deps
  await settledWithin(
    ops
      .releaseInstanceLease(reader, instanceId)
      .catch((err) => log.debug({ err }, 'could not release the instance lease')),
    STOP_WAIT_MS
  )
}

/** Test seam: stop the loop without touching a database. */
export async function __resetInstanceLeaseForTests(): Promise<void> {
  if (running) {
    running.stopped = true
    if (running.timer) clearTimeout(running.timer)
  }
  running = null
  __resetStartupGateForTests()
}
