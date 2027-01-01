/**
 * Transactional test-DB fixture: real Postgres, zero persistence. Every test
 * runs inside a transaction that is ALWAYS rolled back (begin in beforeEach,
 * sentinel-throw rollback in afterEach). Usage, the importOriginal-spread
 * rebind of the global `db`, and the policy on when to mock instead all live
 * in README.md next to this file.
 *
 * Mechanics unique to this file:
 * - The transaction callback parks on a hold promise so one transaction
 *   spans the whole test; rollback releases it and the sentinel throw makes
 *   ROLLBACK the only exit, even on test failure.
 * - `testDb` is a proxy onto the live transaction handle, shaped like the
 *   global `db`. Code under test calling `db.transaction(...)` gets a
 *   savepoint inside the fixture's transaction, so even a committed inner
 *   transaction vanishes at rollback.
 * - The database is the one TEST_DATABASE_URL names (see test-database.ts)
 *   and no other. When it is not set, cannot be reached or fails the suite's
 *   probe, creating the fixture throws, so the file fails. It never skips
 *   and never tries a second database.
 * - The module-level transaction slot is file-scoped (vitest isolates module
 *   registries per file); each file opens its own connection, and tests
 *   within a file must run sequentially (no `it.concurrent`).
 */
import { sql, type Logger } from 'drizzle-orm'
// Direct client import to spin up our own pool — bypasses the global `db`
// proxy/singleton so each test file keeps its own short-lived connection
// (and closes it cleanly in afterAll). The lint rule reserves
// @quackback/db/client for the canonical db.ts entry; this fixture is a
// sanctioned caller of `createDb`, like board-view-filter-parity.test.ts.
// oxlint-disable-next-line no-restricted-imports
import { createDb, createDbFromSql, type Database } from '@quackback/db/client'
import { isInsideDbTransaction, wrapDbTransaction } from '@/lib/server/workspaces/after-commit'
import { chooseTestDatabase, testDatabaseFailure } from './test-database'

/** For race tests that need a second, independent connection pool. */
export { createDbFromSql }

/** The transaction handle type the fixture parks each test inside. */
export type TestTransaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/** Thrown into the transaction callback so postgres always rolls back; compared by identity. */
const ROLLBACK = new Error('db-test-fixture: intentional rollback')

let created = false
let activeDb: Database | null = null
let activeTx: TestTransaction | null = null
let releaseHold: (() => void) | null = null
let txSettled: Promise<void> | null = null

/**
 * The current test's transaction, shaped like the global `db` so it can be
 * dropped in via the importOriginal-spread mock. Property access forwards to
 * the live transaction; using it outside begin()/rollback() throws.
 */
export const testDb: Database = new Proxy({} as Database, {
  get(_, prop) {
    if (!activeTx) {
      throw new Error(
        'db-test-fixture: no active test transaction. Call fixture.begin() in beforeEach.'
      )
    }
    const value = (activeTx as unknown as Record<string | symbol, unknown>)[prop]
    return typeof value === 'function'
      ? (value as (...args: unknown[]) => unknown).bind(activeTx)
      : value
  },
})

/**
 * `testDb` with the guard the real `db` has. Its `transaction` opens an
 * after-commit frame as the real one does, and touching the shared handle
 * inside that callback throws, even to build a subquery: in production that
 * handle would ask the pool for a second connection the transaction is holding.
 * Mock the global `db` with this to prove code under test passes its `tx` on.
 */
export const guardedTestDb: Database = new Proxy({} as Database, {
  get(_, prop) {
    if (isInsideDbTransaction()) {
      throw new Error(
        `db.${String(prop)} was used inside db.transaction; use the transaction handle instead`
      )
    }
    const value = (testDb as unknown as Record<string | symbol, unknown>)[prop]
    if (prop === 'transaction' && typeof value === 'function') {
      return wrapDbTransaction(value as (...args: unknown[]) => unknown)
    }
    return value
  },
})

export interface DbTestFixtureOptions {
  /** The suite's own database (see own-database.ts), instead of the shared one. */
  database?: { url: string }
  /**
   * Schema-currency probe, run against the test database before any test.
   * Select the columns your suite depends on (`limit(0)` is enough); a stale
   * or missing schema then fails the file at once, with the command that
   * migrates the database, instead of failing each test mid-way.
   */
  probe?: (db: Database) => Promise<void>
  /**
   * Drizzle logger for the fixture's connection. A suite can record the
   * statements the code under test sends, to pin how many round trips a
   * read takes.
   */
  logger?: Logger
}

export interface DbTestFixture {
  /**
   * Always true. Creating the fixture throws when the test database cannot be
   * used, so a suite never has to skip on it. Kept for the suites that still
   * read it.
   */
  available: boolean
  /** Open the per-test transaction. Call from beforeEach. */
  begin: () => Promise<void>
  /** Roll the transaction back. Call from afterEach; safe to call when begin failed. */
  rollback: () => Promise<void>
  /** Release the connection. Call from afterAll. */
  close: () => Promise<void>
}

async function endClient(db: Database): Promise<void> {
  // postgres-js attaches its raw client at $client; closing it releases the
  // pool so vitest doesn't hang on exit.
  const raw = (db as unknown as { $client?: { end?: () => Promise<void> } }).$client
  await raw?.end?.()
}

/**
 * Create the file's fixture. Await at module top level: it rejects, and so
 * fails the file, when TEST_DATABASE_URL is not set, names something other
 * than a test database, cannot be reached, or fails the probe.
 */
export async function createDbTestFixture(
  options: DbTestFixtureOptions = {}
): Promise<DbTestFixture> {
  if (created) {
    throw new Error('db-test-fixture: one fixture per test file (testDb is module-global)')
  }
  created = true

  const choice = options.database
    ? chooseTestDatabase({ TEST_DATABASE_URL: options.database.url })
    : chooseTestDatabase()
  if (!choice.ok) throw new Error(choice.message)

  const candidate = createDb(choice.url, { max: 1, prepare: false, logger: options.logger })
  try {
    await candidate.execute(sql`select 1`)
    await options.probe?.(candidate)
  } catch (error) {
    await endClient(candidate).catch(() => {})
    throw testDatabaseFailure(choice, error)
  }
  activeDb = candidate

  const begin = async (): Promise<void> => {
    const db = activeDb
    if (!db) {
      throw new Error('db-test-fixture: the fixture was closed; begin() needs an open one')
    }
    if (activeTx || txSettled) {
      throw new Error('db-test-fixture: begin() called before the previous rollback()')
    }

    let ready!: (tx: TestTransaction) => void
    let failed!: (err: unknown) => void
    const txReady = new Promise<TestTransaction>((resolve, reject) => {
      ready = resolve
      failed = reject
    })
    const hold = new Promise<void>((resolve) => {
      releaseHold = resolve
    })

    // The callback parks on `hold` so the transaction spans the whole test,
    // then throws the sentinel — rollback is the only way out.
    txSettled = db
      .transaction(async (tx) => {
        ready(tx)
        await hold
        throw ROLLBACK
      })
      .catch((err) => {
        if (err !== ROLLBACK) throw err
      })
    // BEGIN itself can fail before the callback runs (dead connection);
    // surface that as a begin() failure instead of hanging on txReady.
    txSettled.catch(failed)

    activeTx = await txReady
  }

  const rollback = async (): Promise<void> => {
    activeTx = null
    releaseHold?.()
    releaseHold = null
    const settled = txSettled
    txSettled = null
    // Surfaces any transaction-machinery error not already thrown in-test.
    if (settled) await settled
  }

  const close = async (): Promise<void> => {
    if (txSettled) await rollback()
    const db = activeDb
    activeDb = null
    if (db) await endClient(db)
  }

  return { available: true, begin, rollback, close }
}
