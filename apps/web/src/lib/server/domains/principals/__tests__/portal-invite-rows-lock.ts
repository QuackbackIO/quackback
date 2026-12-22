/**
 * One at a time, for the tests that count portal invitations or commit them.
 *
 * The daily invitation limit counts every portal invitation in the database,
 * and the test files share one database. A file that commits invitations (the
 * race tests must, so that two connections see each other's rows) would move
 * the count under a file that asserts on it. Each such test holds this lock
 * for as long as its rows exist.
 */
import type postgres from 'postgres'
import { sql } from '@/lib/server/db'

const KEY = 'test:portal-invitation-rows'

/** For a test inside the transactional fixture: held until its rollback. */
export const lockPortalInviteRowsInTransaction = sql`select pg_advisory_xact_lock(hashtext(${KEY}))`

/** For a test that commits: holds the lock on its own connection until `run` settles. */
export async function withPortalInviteRows<T>(pool: postgres.Sql, run: () => Promise<T>) {
  const connection = await pool.reserve()
  try {
    await connection`select pg_advisory_lock(hashtext(${KEY}))`
    try {
      return await run()
    } finally {
      await connection`select pg_advisory_unlock(hashtext(${KEY}))`
    }
  } finally {
    connection.release()
  }
}
