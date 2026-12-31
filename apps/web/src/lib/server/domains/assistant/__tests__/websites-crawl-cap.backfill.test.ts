/**
 * Real-DB coverage for the backfill that raises whole-site websites still at
 * the old page cap (25) to the new default, leaving every other cap alone.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'

import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { assistantWebsites, eq, sql } from '@/lib/server/db'
import type { AssistantWebsiteId } from '@quackback/ids'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

import { stepCrawlCap } from '../websites-crawl-cap.backfill'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: assistantWebsites.id }).from(assistantWebsites).limit(0)
  },
})

describe.skipIf(!fixture.available)('raising the old page cap (real DB, rolled back)', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  const uuids = new Map<AssistantWebsiteId, string>()
  async function insertSite(over: Partial<typeof assistantWebsites.$inferInsert>) {
    const seedUrl = `https://cap-${crypto.randomUUID()}.example.com/`
    const [row] = await testDb
      .insert(assistantWebsites)
      .values({ seedUrl, mode: 'site', ...over })
      .returning({ id: assistantWebsites.id })
    const [raw] = (await testDb.execute(
      sql`SELECT id::text AS id FROM assistant_websites WHERE seed_url = ${seedUrl}`
    )) as unknown as Array<{ id: string }>
    uuids.set(row.id, raw.id)
    return row.id
  }

  async function capOf(id: AssistantWebsiteId) {
    const [row] = await testDb
      .select({ maxPages: assistantWebsites.maxPages })
      .from(assistantWebsites)
      .where(eq(assistantWebsites.id, id))
    return row.maxPages
  }

  it('raises whole-site websites still at 25 to 100, leaves every other, and runs again harmlessly', async () => {
    const old = await insertSite({ maxPages: 25 })
    const chosen = await insertSite({ maxPages: 40 })
    const single = await insertSite({ mode: 'page', maxPages: 1 })
    const legacy = await insertSite({ maxPages: 25, refreshOnly: true })
    const [{ last }] = (await testDb.execute(
      sql`SELECT id::text AS last FROM assistant_websites ORDER BY id DESC LIMIT 1`
    )) as unknown as Array<{ last: string }>
    const step = () => testDb.transaction((tx) => stepCrawlCap(tx, { fromId: null, toId: last }))

    await step()
    expect(await capOf(old)).toBe(100)
    expect(await capOf(chosen)).toBe(40)
    expect(await capOf(single)).toBe(1)
    expect(await capOf(legacy)).toBe(25)

    await step()
    expect(await capOf(old)).toBe(100)
    expect(await capOf(chosen)).toBe(40)
  })

  it('touches only the websites in its range', async () => {
    const old = await insertSite({ maxPages: 25 })
    const uuid = uuids.get(old)!
    // The batch just past this website, then the one that holds it.
    await testDb.transaction((tx) => stepCrawlCap(tx, { fromId: uuid, toId: uuid }))
    expect(await capOf(old)).toBe(25)
    await testDb.transaction((tx) => stepCrawlCap(tx, { fromId: null, toId: uuid }))
    expect(await capOf(old)).toBe(100)
  })
})
