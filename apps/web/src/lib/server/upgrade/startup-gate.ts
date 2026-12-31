/**
 * What startup waits on, and what stops it: the first app-floor check and the
 * start of shutdown.
 *
 * Deliberately a leaf: it imports nothing. `server.ts` reads it on every
 * request and before the boot configuration has been validated, and a remote
 * prober (which has no database) loads it too, so it must not pull in the
 * database client or the schema. The lease itself, which needs both, lives in
 * `instance-lease.ts` and reports its first check here.
 */

/** How long a request waits for the first floor check before it goes ahead. */
export const FIRST_CHECK_WAIT_MS = 5_000

interface FirstCheck {
  /** `done`, or the wait limit, whichever comes first. Built once. */
  settled: Promise<void>
  /** True once `settled` has resolved, so later requests wait on nothing. */
  isSettled: boolean
}

interface GateState {
  firstCheck: FirstCheck | null
  shuttingDown: boolean
}

const gate: GateState = { firstCheck: null, shuttingDown: false }

/**
 * Register the first floor check. Startup calls it once, synchronously, in the
 * same turn that it begins loading the lease module: a request that arrives
 * while that module (the database client and the schema with it) is still
 * loading must already find the gate closed. `done` must never reject.
 */
export function armFirstFloorCheck(done: Promise<void>): void {
  const state: FirstCheck = { settled: done, isSettled: false }
  // One bounded wait for the whole process, not one timer per request.
  let limit: ReturnType<typeof setTimeout> | undefined
  state.settled = Promise.race([
    done,
    new Promise<void>((resolve) => {
      limit = setTimeout(resolve, FIRST_CHECK_WAIT_MS)
      limit.unref?.()
    }),
  ]).then(() => {
    state.isSettled = true
    if (limit) clearTimeout(limit)
  })
  gate.firstCheck = state
}

/**
 * Resolves once the first floor check has an answer, or after a short limit.
 * The request handler waits on it, so a build below the floor exits before it
 * serves anything, and a database that is slow to answer delays the first
 * requests by seconds rather than holding them. Resolves at once when no check
 * was armed (pooled tenancy, a remote prober).
 */
export function instanceLeaseSettled(): Promise<void> {
  const check = gate.firstCheck
  if (!check || check.isSettled) return Promise.resolve()
  return check.settled
}

/**
 * True when this process armed a floor check, which is to say it takes an
 * instance lease. Lets shutdown skip the lease module entirely where there is
 * none to give up: under pooled tenancy and in a remote prober, which has no
 * database and should not load a database client on its way out.
 */
export function floorCheckArmed(): boolean {
  return gate.firstCheck !== null
}

/** Shutdown has begun: nothing new may start. The signal handler calls this first. */
export function markShuttingDown(): void {
  gate.shuttingDown = true
}

export function isShuttingDown(): boolean {
  return gate.shuttingDown
}

/**
 * Run `start` once `floorChecked` has resolved, unless shutdown began first.
 *
 * The first floor check has no time limit, and the shutdown handler is armed
 * before it resolves. Without the second half, a SIGTERM during that check
 * would drain nothing (nothing has started yet), and then the job worker, the
 * backfills and the sweeps would start moments before the process exits, and
 * the exit would cut their work off mid-flight.
 */
export function startAfterFloorCheck<T>(
  floorChecked: Promise<void>,
  start: () => T | Promise<T>
): Promise<T | undefined> {
  return floorChecked.then(() => (gate.shuttingDown ? undefined : start()))
}

/** Test seam. */
export function __resetStartupGateForTests(): void {
  gate.firstCheck = null
  gate.shuttingDown = false
}
