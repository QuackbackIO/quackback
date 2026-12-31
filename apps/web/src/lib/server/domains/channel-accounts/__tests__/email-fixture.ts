import { sql } from '@/lib/server/db'
import { testDb } from '@/lib/server/__tests__/db-test-fixture'

/** Rollback fixtures wrap multiple requests in one outer transaction. They
 * can therefore retain a workspace-default sender while testing a domain,
 * or hold the domain slot while testing a sender. Coordinate these three
 * suites before either write. Real requests commit separately. */
export async function reserveEmailFixture() {
  await testDb.execute(sql`SELECT pg_advisory_xact_lock(hashtext('tests:email-sending-default'))`)
}
