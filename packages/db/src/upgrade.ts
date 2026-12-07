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
 * first.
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
 * unguarded (the heal, the lineage, the index builds, the seed). A holder that
 * has gone stops the run. It holds no snapshot and no table lock, so a
 * concurrent index build does not wait on it. For the same reason a run that
 * finds the mutex taken polls for it rather than blocking on it: a blocked
 * statement keeps its snapshot, and the index build of the run that has the
 * mutex would wait on that snapshot for ever. Each poll is its own short
 * transaction, so a waiting run holds no pooled connection between attempts.
 *
 * The cost is one extra connection for the length of the run, which a pooler
 * in front of the database has to be able to give: two server connections for
 * the run that holds the mutex, however many others are waiting.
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
  /**
   * Called when the ledger has a hole: bundled migrations at or below its own
   * high-water mark that it does not record. The run goes on either way and
   * the hole is in the result; this is for a caller that wants to say so as it
   * happens.
   */
  onLedgerGap?: (gap: LedgerGap) => void
}

export type UpgradeDatabaseResult = RunMigrationsResult

/** How often the transaction-mode mutex holder is asked to answer. */
const MUTEX_KEEPALIVE_MS = 20_000

const MUTEX_POLL_MIN_MS = 100
const MUTEX_POLL_MAX_MS = 1_000

const LOCK_ARGS = `${MIGRATION_LOCK_NS}, hashtext(current_database())`

/** The mutex holder went away, so the run can no longer be sure it is alone. */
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

/**
 * Hold the mutex for the length of `body`, in a transaction on its own
 * connection. `body` gets `assertHeld`, which throws {@link MigrationMutexLost}
 * if the holder no longer answers.
 */
async function withTransactionMutex<T>(
  connectionString: string,
  body: (assertHeld: () => Promise<void>) => Promise<T>
): Promise<T> {
  const holder = postgres(connectionString, { max: 1, onnotice: () => {} })
  const NOT_ACQUIRED = Symbol('not-acquired')
  let acquired = false
  // The body's own failure, so it can be told apart from the holder's.
  let bodyError: { error: unknown } | null = null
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

        let lost: unknown = null
        const assertHeld = async () => {
          if (lost) throw new MigrationMutexLost(lost)
          await tx.unsafe('SELECT 1').catch((err: unknown) => {
            lost = err
            throw new MigrationMutexLost(err)
          })
        }
        const keepalive = setInterval(() => {
          tx.unsafe('SELECT 1').catch((err: unknown) => {
            lost = err
          })
        }, MUTEX_KEEPALIVE_MS)
        keepalive.unref?.()
        try {
          return { value: await body(assertHeld) }
        } catch (error) {
          bodyError = { error }
          throw error
        } finally {
          clearInterval(keepalive)
        }
      })
      if (outcome !== NOT_ACQUIRED) return (outcome as { value: T }).value
      await new Promise((resolve) => setTimeout(resolve, wait))
    }
  } catch (error) {
    // Before the lock was taken this is an ordinary connection failure. After
    // it, anything that is not the body's own error came from the holder: its
    // connection closed under the run, or its commit failed.
    const fromBody = (bodyError as { error: unknown } | null)?.error === error
    if (!acquired || fromBody || error instanceof MigrationMutexLost) throw error
    throw new MigrationMutexLost(error)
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
  } = options

  if (lockTimeoutMs !== undefined && !Number.isSafeInteger(lockTimeoutMs)) {
    throw new Error(`lockTimeoutMs must be an integer number of milliseconds, got ${lockTimeoutMs}`)
  }

  if (requireSessionMode) assertSessionModeDsn(connStr)

  const steps = async (
    sql: postgres.Sql,
    assertHeld: () => Promise<void>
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
    const healed = await dropInvalidIndexes(sql)

    onStep('migrate')
    await assertHeld()
    await migrateWithProgress(sql, plan, migrationsFolder, onPending, onMigration, lockTimeoutMs)

    if (concurrentIndexes) {
      onStep('concurrent-indexes')
      await assertHeld()
      await ensureConcurrentIndexes(sql, CONCURRENT_INDEX_SPECS, onIndexBuild)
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
  // it, so every statement has to land on the same backend.
  const sql = postgres(connStr, { max: 1, onnotice: () => {} })
  try {
    if (!lock) return await steps(sql, async () => {})

    onStep('lock')
    if (!requireSessionMode) {
      return await withTransactionMutex(connStr, (assertHeld) => steps(sql, assertHeld))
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
    try {
      return await steps(sql, async () => {})
    } finally {
      await sql.unsafe(`SELECT pg_advisory_unlock(${LOCK_ARGS})`).catch(() => {})
    }
  } finally {
    await sql.end()
  }
}
