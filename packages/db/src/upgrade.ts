/**
 * `upgradeDatabase()`: the one routine that brings a database up to this build.
 *
 * Every path that upgrades a database runs it: the container's boot migration
 * (`migrate.ts`), the fleet migrator, and a pooled replica catching a workspace
 * up at pool checkout (both through the fleet's `migrateDirect`). From any
 * starting version it does the same steps in the same order:
 *
 * 1. **mutex**: one run per database at a time;
 * 2. **app floor**: a build older than the database allows stops here, before
 *    it plans or writes anything;
 * 3. **ledger**: read what the database records as applied, and report a hole
 *    in it;
 * 4. **requirements, extensions, invalid-index heal**;
 * 5. **expand lineage**: the pending migrations, in one transaction;
 * 6. **boot indexes**: the concurrent index builds;
 * 7. **seed**: the system data;
 * 8. **verify**: post-conditions, against the catalogue;
 * 9. **contracts**: remove what no running build needs any more. Nothing yet:
 *    see {@link tryContracts}.
 *
 * What differs between callers is policy, passed in: whether a pooled endpoint
 * is refused, and what to do about a ledger that is not an unbroken prefix.
 * The fleet decides the second before it calls (its replay gate and gap heal
 * need the migration-contract scanner, which lives with the app). A
 * self-hosted boot is told about a hole and carries on.
 *
 * ## The mutex, and why there are two ways to hold it
 *
 * Both take the same advisory lock key, so they exclude each other, and they
 * exclude the session lock older builds take.
 *
 * **Session** (`requireSessionMode: true`, the default, and what the fleet
 * uses). A session advisory lock on the run's own connection. It is only
 * correct on a direct endpoint, which is why the pooled endpoint is refused
 * first. The lock lives on one backend, and the client reopens a dropped
 * connection without a word, so the client's own connection lifetime limit is
 * turned off and each guarded step asks `pg_locks` whether this backend still
 * holds the lock.
 *
 * Both modes **poll** for the lock (`pg_try_advisory_lock`, 100 ms rising to
 * 1 s) instead of blocking on it. A statement blocked on an advisory lock keeps
 * its snapshot for as long as it waits, and the run that holds the lock waits
 * for every older snapshot in `CREATE INDEX CONCURRENTLY`. Measured on two runs
 * started together on an empty database: in session mode Postgres detects the
 * cycle and fails one run with "deadlock detected"; with the lock on a second
 * connection it cannot see the cycle and both hang.
 *
 * **Transaction** (`requireSessionMode: false`, the self-hosted boot, which
 * runs against whatever `DATABASE_URL` names). Through a transaction-mode
 * pooler a session lock is taken on whichever server connection served that
 * one statement and is left there when the client goes: it does not exclude,
 * and it strands. So this mode holds `pg_advisory_xact_lock` inside a
 * transaction that stays open on a **second connection** for the length of the
 * run. A pooler pins a server connection to a client for as long as its
 * transaction is open, and the lock ends with the transaction however the
 * client leaves, so there is nothing to strand.
 *
 * It cannot be the lineage transaction itself. The invalid-index heal runs
 * before the lineage and the index builds after it, and both must be inside
 * the mutex: a second replica's heal would otherwise drop the index the first
 * is still building.
 *
 * The holder does nothing while the run works, so three things keep it honest:
 * it turns `idle_in_transaction_session_timeout` off for itself, it sends a
 * trivial statement every 20 seconds so a pooler's own idle limit does not
 * close it, and the run asks it to answer before each step that must not run
 * unguarded (the heal, the lineage, every index build, the seed). A holder
 * that has gone stops the run: at the next step that asks, or, when the
 * keepalive notices in the middle of a step, at once, by closing the work
 * connection so that a lineage transaction still in flight cannot commit. An
 * index build in flight is left to finish instead, and the next one is
 * refused: a killed build leaves an invalid index to rebuild from nothing.
 *
 * Between statements the holder has no snapshot and no table lock, so a
 * concurrent index build does not wait on it. During a statement it does have a
 * snapshot, and a build that starts then waits for the holder's transaction to
 * end, which is the end of the run: for ever. So the keepalive is stopped for
 * the heal and for the index builds, and the holder is asked to answer only
 * between builds, with the answer waited for before the next build starts.
 * For the same reason a run that finds the mutex taken polls for it rather
 * than blocking on it: a blocked statement keeps its snapshot, and the index
 * build of the run that has the mutex would wait on that snapshot for ever.
 * Each poll is its own short transaction, so a waiting run holds no pooled
 * connection between attempts.
 *
 * Builds before 0.17 do block on it, in `pg_advisory_lock`, and one of them can
 * start in the middle of an upgrade: a replica still on the old version that
 * restarts. Its blocked statement is such a snapshot, and nothing bounds its
 * wait. So while the index builds run, a third connection looks for exactly
 * that (a build waiting on a session that is itself waiting for this mutex)
 * and cancels the older build's wait: see {@link lockWaitWatch}. The older
 * runner fails with "canceling statement due to user request" and its
 * container exits; its next start queues again or finds the upgrade done.
 *
 * The same key cannot also be taken inside the lineage transaction as a second
 * guard: advisory locks belong to a session, the holder's session has this
 * one, and the lineage would wait on it for as long as the holder lives.
 *
 * The cost is one extra connection for the length of the run, which a pooler
 * in front of the database has to be able to give: two server connections for
 * the run that holds the mutex, however many others are waiting, and a third
 * while it builds an index. An older build that is blocked on the mutex pins a
 * server connection of its own for as long as it waits, so a pool has to have
 * four for that case to end: with fewer, the look that would cancel the older
 * build's wait cannot get a connection.
 *
 * ## Lock waits
 *
 * `lockTimeoutMs` bounds lock waits in the lineage with `SET LOCAL`, as the
 * first statement of the lineage transaction. No session setting is left
 * behind in either mode.
 *
 * ## Atomicity, and exactly where it stops
 *
 * Drizzle wraps the lineage in one transaction, so the lineage is atomic.
 * Everything around it is not: the extension creation, the index builds and
 * the seed each run outside that transaction. A kill in the tail leaves a
 * complete ledger and a broken database, which is why the result reports the
 * post-condition verdict separately from the ledger and why a caller must
 * never read "all migrations applied" as "the database is correct".
 */
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import * as schema from './schema'
import { seedSystemData } from './seed-system'
import {
  MIGRATION_LOCK_NS,
  assertMigrationPreflight,
  dropInvalidIndexes,
  ensureConcurrentIndexes,
  ensureExtensions,
  verifySchemaPostconditions,
  CONCURRENT_INDEX_SPECS,
  type PostconditionReport,
} from './schema-ops'
import { ledgerGapFor, readAppliedLedger, type LedgerGap } from './schema-version'
import { APP_VERSION, assertAppFloor } from './upgrade-state'
import {
  MIGRATIONS_FOLDER,
  assertSessionModeDsn,
  migrateWithProgress,
  planMigrations,
  type ContractsReport,
  type RunMigrationsOptions,
  type RunMigrationsResult,
} from './migrate-runtime'

export * from './migrate-runtime'

export interface UpgradeDatabaseOptions extends RunMigrationsOptions {
  /** Fleet preflight on the work connection, before the mutex or any upgrade step. */
  beforeLock?: (sql: postgres.Sql) => Promise<void>
  /**
   * Called when the ledger has a hole: bundled migrations at or below its own
   * high-water mark that it does not record. The run goes on either way and
   * the hole is in the result; this is for a caller that wants to say so as it
   * happens.
   */
  onLedgerGap?: (gap: LedgerGap) => void
  /**
   * Called when the run finished and only giving the mutex up failed (the
   * holder's commit, or the session unlock). The result is still returned: the
   * lock ends with its connection either way. Worth a warning, not a failure.
   */
  onMutexReleaseError?: (error: unknown) => void
  /**
   * Called when an older build was waiting for the migration lock in a way that
   * held up an index build of this run. With `pids`, its wait was cancelled and
   * the build goes on. With `error`, the check itself failed (the role may not
   * cancel that session, say): the build may wait for as long as the older
   * build does. An error is reported once per run.
   */
  onLockWaitCancelled?: (event: LockWaitCancelledEvent) => void
  /**
   * How often the transaction-mode mutex holder is asked to answer, in
   * milliseconds. Leave it alone: it is here so a test can see the keepalive
   * act within a step that takes seconds.
   */
  mutexKeepaliveMs?: number
}

export type UpgradeDatabaseResult = RunMigrationsResult

export interface LockWaitCancelledEvent {
  /** Backends whose wait for the migration lock was cancelled. */
  pids: number[]
  /** Set, with no pids, when looking for them or cancelling them failed. */
  error?: unknown
}

/** How often the transaction-mode mutex holder is asked to answer. */
const MUTEX_KEEPALIVE_MS = 20_000

const MUTEX_POLL_MIN_MS = 100
const MUTEX_POLL_MAX_MS = 1_000

/** `insufficient_privilege`: this role may not cancel that session. */
const INSUFFICIENT_PRIVILEGE = '42501'

/** How often a run that is building an index looks for an older build in its way. */
const LOCK_WAIT_WATCH_MS = 500

const LOCK_ARGS = `${MIGRATION_LOCK_NS}, hashtext(current_database())`

/**
 * The `pg_locks` rows of the migration advisory lock on this database, as
 * conditions on the row aliased `l`.
 *
 * `pg_locks` shows the second key as an `oid`, which is unsigned, and
 * `hashtext` is negative for about half of all database names: hence the mask.
 */
function migrationLockRowSql(secondKey = 'hashtext(current_database())'): string {
  return `l.locktype = 'advisory'
      AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
      AND l.classid = ${MIGRATION_LOCK_NS}
      AND l.objid = ((${secondKey})::bigint & 4294967295)::oid
      AND l.objsubid = 2`
}

/**
 * True when this backend holds the session advisory lock. Asked of `pg_locks`
 * rather than assumed: postgres.js reconnects without a word when a connection
 * drops between statements, and the new backend has no lock.
 *
 * `secondKey` is a SQL expression of type `int4`; a test passes literals to
 * pin both signs.
 */
export function sessionLockHeldSql(secondKey = 'hashtext(current_database())'): string {
  return `
  SELECT EXISTS (
    SELECT 1 FROM pg_locks l
    WHERE l.granted AND l.pid = pg_backend_pid()
      AND ${migrationLockRowSql(secondKey)}
  ) AS held`
}

/**
 * Cancel the lock wait of every session that is blocked on the migration lock
 * and is, right now, what a concurrent index build is waiting for. Returns the
 * backends it cancelled.
 *
 * Only a build older than 0.17 is ever blocked on this lock (this one polls),
 * and only one that a build is waiting on is touched: a build waits for older
 * snapshots as a wait on their `virtualxid`, and `pg_blocking_pids` names the
 * session behind the one it is on. Read from `pg_locks` alone, which shows
 * every session's rows to any role. `pg_cancel_backend` needs the session to
 * belong to this role (or `pg_signal_backend`); two versions of one install
 * connect as the same role.
 */
export const CANCEL_BLOCKING_LOCK_WAITS_SQL = `
  SELECT waiter.pid, pg_cancel_backend(waiter.pid) AS cancelled
  FROM (
    SELECT DISTINCT l.pid
    FROM pg_locks build
    CROSS JOIN LATERAL unnest(pg_blocking_pids(build.pid)) AS blocking(pid)
    JOIN pg_locks l ON l.pid = blocking.pid
    WHERE build.locktype = 'virtualxid' AND NOT build.granted
      AND NOT l.granted
      AND ${migrationLockRowSql()}
  ) waiter`

/**
 * While index builds run under the transaction-mode mutex: look, on a
 * connection of its own, for an older build whose wait for the mutex a build is
 * waiting on, and cancel that wait ({@link CANCEL_BLOCKING_LOCK_WAITS_SQL}).
 *
 * Without it the run never ends. The build waits for the older build's
 * snapshot, the older build waits for the mutex, and the mutex is held by a
 * third session until the builds are done, so Postgres sees no deadlock to
 * break. (In session mode the build's own backend holds the lock, Postgres does
 * see it, and it fails one of the two.)
 *
 * A connection of its own because the other two cannot ask: the work
 * connection is in the build, and a statement on the holder would be one more
 * snapshot for the build to wait on, for ever. Each look is one short
 * statement, so through a pooler it holds a server connection only that long.
 * It connects at the first look, and nothing looks until a build starts.
 *
 * Best effort: a look that fails is reported, once, and the builds go on. A
 * role that may not cancel the older build's session (`insufficient_privilege`)
 * will not be allowed to a moment later either, so that failure also ends the
 * looking; any other is tried again at the next interval.
 */
export function lockWaitWatch(
  connectionString: string,
  onEvent: (event: LockWaitCancelledEvent) => void,
  intervalMs = LOCK_WAIT_WATCH_MS
): { start: () => void; stop: () => Promise<void> } {
  const watcher = postgres(connectionString, { max: 1, onnotice: () => {} })
  let failed = false
  let gaveUp = false
  const timer = mutexKeepalive(
    async () => {
      if (gaveUp) return
      const rows = await watcher.unsafe<{ pid: number; cancelled: boolean }[]>(
        CANCEL_BLOCKING_LOCK_WAITS_SQL
      )
      // Not cancelled: the session ended between being found and being told.
      const pids = rows.filter((row) => row.cancelled).map((row) => row.pid)
      if (pids.length > 0) onEvent({ pids })
    },
    intervalMs,
    (error) => {
      if ((error as { code?: unknown }).code === INSUFFICIENT_PRIVILEGE) gaveUp = true
      if (failed) return
      failed = true
      onEvent({ pids: [], error })
    }
  )
  return {
    start: timer.start,
    async stop() {
      await timer.stop()
      await watcher.end({ timeout: 5 }).catch(() => {})
    },
  }
}

/**
 * Throws {@link MigrationMutexLost} unless the backend behind `sql` holds the
 * session advisory lock. `sql` must be a one-connection client.
 */
export async function assertSessionMutexHeld(sql: postgres.Sql): Promise<void> {
  let held = false
  try {
    const [row] = await sql.unsafe<{ held: boolean }[]>(sessionLockHeldSql())
    held = row?.held === true
  } catch (cause) {
    throw new MigrationMutexLost(cause)
  }
  if (!held) {
    throw new MigrationMutexLost(
      new Error('this connection no longer holds the migration advisory lock')
    )
  }
}

/** The mutex is gone, so the run can no longer be sure it is alone. */
export class MigrationMutexLost extends Error {
  constructor(cause: unknown) {
    super(
      'The migration lock was lost while the upgrade was running: the connection that holds it ' +
        'closed. The upgrade stopped rather than carry on unguarded. Anything already committed ' +
        'stays; start again and it continues from there.',
      { cause }
    )
    this.name = 'MigrationMutexLost'
  }
}

/** What a run asks of the mutex while it works. */
export interface MutexGuard {
  /**
   * Throws {@link MigrationMutexLost} unless the mutex is still held. When it
   * returns, the statement it asked with has finished.
   */
  assertHeld: () => Promise<void>
  /**
   * Run `work` with the keepalive stopped, so the connection that holds the
   * mutex has no statement in flight unless `work` itself calls `assertHeld`
   * (and waits for it). For work that waits on other sessions' snapshots: see
   * {@link mutexKeepalive}.
   */
  quietly: <T>(work: () => Promise<T>) => Promise<T>
}

const UNGUARDED: MutexGuard = { assertHeld: async () => {}, quietly: (work) => work() }

/**
 * The timer that keeps the transaction-mode mutex holder from idling out.
 *
 * It can be stopped, and stopping waits for a ping in flight. That matters for
 * `CREATE INDEX CONCURRENTLY`, which waits for every transaction that had a
 * snapshot when the build reached its last phase, and waits for the
 * **transaction** to end, not the snapshot. A holder caught mid-ping has a
 * snapshot, and its transaction ends only when the run does, so a build that
 * started during a ping would wait for ever. Measured: a build started while
 * another session's statement was in flight returned when that session's
 * transaction ended, ten seconds after its statement had.
 *
 * One ping at a time: a ping that has not answered is not sent again.
 */
export function mutexKeepalive(
  ping: () => Promise<unknown>,
  intervalMs: number,
  onLost: (cause: unknown) => void
): { start: () => void; stop: () => Promise<void> } {
  let timer: ReturnType<typeof setInterval> | null = null
  let inFlight: Promise<void> | null = null
  const fire = () => {
    if (inFlight) return
    inFlight = ping()
      .then(
        () => {},
        (cause: unknown) => onLost(cause)
      )
      .finally(() => {
        inFlight = null
      })
  }
  return {
    start() {
      if (timer) return
      timer = setInterval(fire, intervalMs)
      timer.unref?.()
    },
    async stop() {
      if (timer) clearInterval(timer)
      timer = null
      if (inFlight) await inFlight
    },
  }
}

interface TransactionMutexHooks {
  /**
   * The holder went away while the body was still working, outside `quietly`.
   * Must stop that work for good (close its connection), so that nothing it
   * has in flight can commit unguarded.
   */
  abort: () => Promise<void>
  /** The body finished, and only giving the mutex up failed. */
  onReleaseError: (error: unknown) => void
  keepaliveMs?: number
}

/**
 * Hold the mutex for the length of `body`, in a transaction on its own
 * connection. `body` gets a {@link MutexGuard}.
 *
 * What a caller sees when something goes wrong:
 *
 * - the body threw: the body's own error, whatever the holder's rollback did;
 * - the holder went away while the body worked: `hooks.abort()` is called and
 *   {@link MigrationMutexLost} is thrown, whether a step noticed (`assertHeld`)
 *   or, in the middle of one, the keepalive or the client did;
 * - the holder went away during `quietly` work: the statement in flight is
 *   left to finish and the work fails at its next `assertHeld`. That work is
 *   the index builds, and a build that is killed leaves an invalid index that
 *   the next run rebuilds from nothing. Where something closes the holder
 *   after a fixed idle time, killing would mean the same build never finishes
 *   on any run; left alone, each run gets at least one build further.
 * - the body finished and only the holder's commit failed: the body's result,
 *   after `hooks.onReleaseError`. The lock ends with the holder's connection
 *   either way, so there is nothing left to undo and nothing to fail for.
 */
export async function withTransactionMutex<T>(
  connectionString: string,
  body: (guard: MutexGuard) => Promise<T>,
  hooks: TransactionMutexHooks
): Promise<T> {
  // No lifetime limit: the client must never retire this connection itself.
  const holder = postgres(connectionString, { max: 1, max_lifetime: null, onnotice: () => {} })
  const NOT_ACQUIRED = Symbol('not-acquired')
  let acquired = false
  // How the body ended, so its outcome can be told apart from the holder's.
  let bodyError: { error: unknown } | null = null
  let bodyDone: { value: T } | null = null
  // The body itself, and whether it is inside `quietly` right now.
  let working: Promise<T> | null = null
  let quiet = false
  try {
    // Each attempt is its own short transaction, and a failed attempt ends it.
    // Two reasons, both measured rather than assumed:
    //
    // - A statement blocked in `pg_advisory_xact_lock` holds its snapshot for
    //   as long as it waits, and the run that has the lock may be in `CREATE
    //   INDEX CONCURRENTLY`, which waits for every older snapshot to go. Each
    //   waits on the other, on different backends, so Postgres sees no deadlock
    //   to break.
    // - A waiter that kept one transaction open while it polled would pin a
    //   pooled server connection for the whole wait. Behind a small pool the
    //   waiters would take every connection and starve the run that holds the
    //   lock of its second one.
    for (let wait = MUTEX_POLL_MIN_MS; ; wait = Math.min(wait * 2, MUTEX_POLL_MAX_MS)) {
      const outcome = await holder.begin(async (tx) => {
        // A server that closes idle transactions would close this one mid-run.
        await tx.unsafe('SET LOCAL idle_in_transaction_session_timeout = 0')
        const [row] = await tx.unsafe<{ got: boolean }[]>(
          `SELECT pg_try_advisory_xact_lock(${LOCK_ARGS}) AS got`
        )
        if (!row?.got) return NOT_ACQUIRED
        acquired = true

        let lost: { cause: unknown } | null = null
        let signalLost!: (error: MigrationMutexLost) => void
        const whenLost = new Promise<never>((_, reject) => (signalLost = reject))
        // Observed through the race below; never an unhandled rejection.
        whenLost.catch(() => {})
        // The keepalive found the holder gone: the body is in the middle of
        // something and has to be interrupted. A step that asks and gets no
        // answer needs no interrupting; it throws where it stands.
        let interrupted: MigrationMutexLost | null = null
        const keepalive = mutexKeepalive(
          () => tx.unsafe('SELECT 1'),
          hooks.keepaliveMs ?? MUTEX_KEEPALIVE_MS,
          (cause) => {
            lost ??= { cause }
            interrupted ??= new MigrationMutexLost(lost.cause)
            signalLost(interrupted)
          }
        )
        const assertHeld = async () => {
          if (lost) throw new MigrationMutexLost(lost.cause)
          await tx.unsafe('SELECT 1').catch((cause: unknown) => {
            lost ??= { cause }
            throw new MigrationMutexLost(lost.cause)
          })
        }
        const guard: MutexGuard = {
          assertHeld,
          async quietly(work) {
            await keepalive.stop()
            quiet = true
            try {
              return await work()
            } finally {
              quiet = false
              keepalive.start()
            }
          },
        }

        keepalive.start()
        const work = body(guard)
        working = work
        // If the keepalive wins the race the body is abandoned mid-step; its
        // own rejection, when the abort reaches it, has nowhere else to go.
        work.catch(() => {})
        try {
          bodyDone = { value: await Promise.race([work, whenLost]) }
        } catch (error) {
          bodyError = { error }
          // Interrupted: the holder is gone and the body still has a statement,
          // or a whole lineage transaction, in flight. Stop it before reporting.
          if (interrupted && error === interrupted) await hooks.abort().catch(() => {})
          throw error
        } finally {
          await keepalive.stop()
        }
        return bodyDone
      })
      if (outcome !== NOT_ACQUIRED) return (outcome as { value: T }).value
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  } catch (error) {
    // Before the lock was taken this is an ordinary connection failure.
    if (!acquired) throw error
    // The body's own error wins over whatever the holder's rollback then did.
    const failed = bodyError as { error: unknown } | null
    if (failed) throw failed.error
    // The body finished and the holder's commit failed. The mutex was held
    // for the whole body (its last step asked), and it is gone now either way.
    const done = bodyDone as { value: T } | null
    if (done) {
      hooks.onReleaseError(error)
      return done.value
    }
    // The holder's connection closed under a body that is still working (the
    // client ends the transaction the moment its connection goes, without
    // waiting for the body).
    const lostError = error instanceof MigrationMutexLost ? error : new MigrationMutexLost(error)
    const stillWorking = working as Promise<T> | null
    if (quiet && stillWorking) {
      // Quiet work finishes its statement in flight and stops itself at its
      // next `assertHeld`. Its own failure, if it has one, is the one to report.
      const own = await stillWorking.then(
        () => null,
        (failure: unknown) => ({ failure })
      )
      throw own && !(own.failure instanceof MigrationMutexLost) ? own.failure : lostError
    }
    // Anything else is stopped before reporting.
    await hooks.abort().catch(() => {})
    throw lostError
  } finally {
    await holder.end({ timeout: 5 }).catch(() => {})
  }
}

/**
 * The contract step: remove schema that no running build needs any more.
 *
 * This build carries no contract specs, so it does nothing and says so. It is
 * its own exported function, called as the last step of
 * {@link upgradeDatabase}, because the runner is not the only place that will
 * need to attempt contracts: a deployment that migrates in a job before its
 * servers roll (`SKIP_MIGRATIONS=true` with a pre-upgrade hook) runs the
 * routine while the old servers are still serving, which is exactly when a
 * contract must not run, and never runs it again afterwards. Whatever attempts
 * contracts once the roll is over calls this.
 *
 * It will run a contract only when no server older than the contract's
 * `safeAfter` can be serving (`upgrade-state.ts` holds the leases and the
 * first-boot record that answer that), and running one raises
 * `min_app_version`.
 */
export async function tryContracts(_context: {
  sql: postgres.Sql
  appVersion: string
  postconditions: PostconditionReport | null
}): Promise<ContractsReport> {
  return { specs: 0, ran: [] }
}

/**
 * Bring a database up to this build. See the module comment for the steps.
 *
 * @param connectionString - Optional connection string. Defaults to DATABASE_URL env var.
 */
export async function upgradeDatabase(
  connectionString?: string,
  options: UpgradeDatabaseOptions = {}
): Promise<UpgradeDatabaseResult> {
  const connStr = connectionString || process.env.DATABASE_URL

  if (!connStr) {
    throw new Error('DATABASE_URL environment variable is required')
  }

  const {
    lock = true,
    concurrentIndexes = true,
    seed = true,
    verify = true,
    requireSessionMode = true,
    migrationsFolder = MIGRATIONS_FOLDER,
    lockTimeoutMs,
    appVersion = APP_VERSION,
    onStep = () => {},
    onPending = () => {},
    onMigration = () => {},
    onIndexBuild = () => {},
    onLedgerGap = () => {},
    onMutexReleaseError = () => {},
    onLockWaitCancelled = () => {},
    mutexKeepaliveMs = MUTEX_KEEPALIVE_MS,
  } = options

  // Before anything connects, let alone writes: a bad option must not be found
  // after extensions were created and invalid indexes dropped.
  if (lockTimeoutMs !== undefined && (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 0)) {
    throw new Error(
      `lockTimeoutMs must be a non-negative integer number of milliseconds, got ${lockTimeoutMs}`
    )
  }

  if (requireSessionMode) assertSessionModeDsn(connStr)

  const steps = async (
    sql: postgres.Sql,
    { assertHeld, quietly }: MutexGuard
  ): Promise<UpgradeDatabaseResult> => {
    onStep('app-floor')
    // Before anything writes, and before anything is even planned: a build
    // older than the database allows must not migrate it (drizzle would apply
    // nothing, the ledger being ahead) and above all must not seed it, because
    // the seed writes this build's idea of the system data into a schema a
    // newer build has already changed. Throws AppBelowFloorError.
    await assertAppFloor(sql, appVersion)

    onStep('ledger')
    // Drizzle applies what is above the ledger's newest row and never looks
    // below it, so a hole is invisible to the lineage step. Found here, under
    // the mutex, and reported; closing one is the caller's decision, made
    // before it calls, because it means replaying migrations.
    const ledgerGap = ledgerGapFor(await readAppliedLedger(sql))
    if (ledgerGap) onLedgerGap(ledgerGap)

    onStep('requirements')
    // A server that cannot finish this run is told so by name here, instead of
    // failing minutes into the transaction. Only what this run will exercise
    // is required (see PreflightNeeds).
    const plan = await planMigrations(sql, migrationsFolder)
    await assertMigrationPreflight(sql, {
      migrationsPending: plan.pending.length > 0,
      extensions: plan.pending.length > 0 || concurrentIndexes,
      tempTables: plan.usesTempTables,
    })

    onStep('extensions')
    await ensureExtensions(sql)

    onStep('heal-invalid-indexes')
    await assertHeld()
    const healed = await quietly(() => dropInvalidIndexes(sql))

    onStep('migrate')
    await assertHeld()
    await migrateWithProgress(sql, plan, migrationsFolder, onPending, onMigration, lockTimeoutMs)

    if (concurrentIndexes) {
      onStep('concurrent-indexes')
      // The builds can run for minutes each, and each waits on other sessions'
      // snapshots. So the mutex is asked for before every one of them, not once
      // for the lot, and the keepalive is stopped for the whole step so that the
      // holder never has a statement in flight when a build starts (see
      // mutexKeepalive). Asking before each build is what keeps the holder's
      // connection from idling out in the meantime.
      //
      // An older build queued on the mutex would hold a build up for ever where
      // the mutex is on its own connection: watched for from the first build
      // that starts until the last is done (see lockWaitWatch).
      const watch = lock && !requireSessionMode ? lockWaitWatch(connStr, onLockWaitCancelled) : null
      try {
        await quietly(() =>
          ensureConcurrentIndexes(
            sql,
            CONCURRENT_INDEX_SPECS,
            (event) => {
              if (event.phase === 'start') watch?.start()
              onIndexBuild(event)
            },
            assertHeld
          )
        )
      } finally {
        await watch?.stop()
      }
    }

    if (seed) {
      onStep('seed')
      await assertHeld()
      // Seed the reference data every workspace needs (statuses, roles,
      // permissions). Idempotent — re-running on a seeded workspace is a no-op.
      await seedSystemData(drizzle(sql, { schema }))
    }

    let postconditions: PostconditionReport | null = null
    if (verify) {
      onStep('verify')
      postconditions = await verifySchemaPostconditions(sql)
    }

    onStep('contracts')
    await assertHeld()
    const contracts = await tryContracts({ sql, appVersion, postconditions })

    return {
      healed: healed.dropped,
      unhealable: healed.skipped,
      postconditions,
      ledgerGap,
      contracts,
    }
  }

  onStep('connect')
  // One connection for the work. In session mode the advisory lock is taken on
  // it, so every statement has to land on the same backend: no lifetime limit,
  // or the client would retire the connection between two statements of a long
  // run and carry on, on a new backend that holds no lock.
  const sql = postgres(connStr, { max: 1, max_lifetime: null, onnotice: () => {} })
  try {
    if (options.beforeLock) await options.beforeLock(sql)
    if (!lock) return await steps(sql, UNGUARDED)

    onStep('lock')
    if (!requireSessionMode) {
      return await withTransactionMutex(connStr, (guard) => steps(sql, guard), {
        // Closing the work connection is what stops it: nothing it has in
        // flight can commit once the socket is gone.
        abort: () => sql.end({ timeout: 0 }),
        onReleaseError: onMutexReleaseError,
        keepaliveMs: mutexKeepaliveMs,
      })
    }

    // Polled for the same reason as the other mode: a statement blocked in
    // `pg_advisory_lock` keeps its snapshot, and the run that has the lock
    // waits for that snapshot in `CREATE INDEX CONCURRENTLY`. Here both waits
    // are on one backend each, so Postgres does see the cycle, and ends it by
    // failing one of the runs with "deadlock detected".
    for (let wait = MUTEX_POLL_MIN_MS; ; wait = Math.min(wait * 2, MUTEX_POLL_MAX_MS)) {
      const [row] = await sql.unsafe<{ got: boolean }[]>(
        `SELECT pg_try_advisory_lock(${LOCK_ARGS}) AS got`
      )
      if (row?.got) break
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
    // The lock lives on this backend and nowhere else. A connection that
    // dropped and was reopened still answers, on a backend without it, so each
    // guarded step asks the catalogue whether this backend holds it.
    const sessionGuard: MutexGuard = {
      assertHeld: () => assertSessionMutexHeld(sql),
      quietly: (work) => work(),
    }
    let result: UpgradeDatabaseResult
    try {
      result = await steps(sql, sessionGuard)
    } catch (error) {
      await sql.unsafe(`SELECT pg_advisory_unlock(${LOCK_ARGS})`).catch(() => {})
      throw error
    }
    await sql.unsafe(`SELECT pg_advisory_unlock(${LOCK_ARGS})`).catch(onMutexReleaseError)
    return result
  } finally {
    await sql.end()
  }
}
