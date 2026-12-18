/**
 * The startup backfill that raises the page cap of whole-site websites still
 * at the old default (25) to the new one (`CRAWL_DEFAULT_MAX_PAGES`).
 *
 * Only a website that follows links is raised: a refresh-only website made
 * from older pages has its page count for a cap, so a 25 there is a count,
 * not the old default. A website at any other cap keeps it. A walk that runs
 * again finds nothing left at 25 and changes nothing.
 *
 * An older replica adds websites at 25 during a rolling deploy, so a
 * follow-up walks the table again about an hour later.
 */
import { sql } from 'drizzle-orm'
import { assistantWebsites, type Transaction } from '@/lib/server/db'
import type {
  BackfillDb,
  BackfillRange,
  BackfillWalk,
  BatchedBackfill,
} from '@/lib/server/backfills/batched'
import { WEBSITES_REQUIRE_MIGRATION } from './website-sync-jobs'
import { CRAWL_DEFAULT_MAX_PAGES } from './website-sync'

/** The cap every whole-site website was added with before it was raised. */
export const OLD_CRAWL_DEFAULT_MAX_PAGES = 25

export async function stepCrawlCap(
  tx: Transaction,
  { fromId, toId }: BackfillRange
): Promise<void> {
  const s = assistantWebsites
  await tx.execute(sql`
    UPDATE ${s} SET max_pages = ${CRAWL_DEFAULT_MAX_PAGES}
    WHERE ${s.id} <= ${toId}::uuid AND (${fromId}::uuid IS NULL OR ${s.id} > ${fromId}::uuid)
      AND ${s.maxPages} = ${OLD_CRAWL_DEFAULT_MAX_PAGES}
      AND ${s.mode} = 'site' AND NOT ${s.refreshOnly}
  `)
}

/**
 * A whole-site website at 25 is raised; one at 40 and a refresh-only one at
 * 25 are not. The rows are committed to a shared database, so the check
 * removes them.
 */
const crawlCapWalk: BackfillWalk = {
  table: 'assistant_websites',
  batchSize: 500,
  pauseMs: 50,
  step: stepCrawlCap,
  fixture: async (db) => {
    const tag = crypto.randomUUID()
    const seed = (name: string) => `https://cap-${name}-${tag}.example.com/`
    const pattern = `%-${tag}.example.com/`
    await db.insert(assistantWebsites).values([
      { seedUrl: seed('old'), mode: 'site', maxPages: OLD_CRAWL_DEFAULT_MAX_PAGES },
      { seedUrl: seed('chosen'), mode: 'site', maxPages: 40 },
      {
        seedUrl: seed('legacy'),
        mode: 'site',
        maxPages: OLD_CRAWL_DEFAULT_MAX_PAGES,
        refreshOnly: true,
      },
    ])
    return async (check: BackfillDb) => {
      const rows = (await check.execute(sql`
        SELECT seed_url, max_pages FROM assistant_websites WHERE seed_url LIKE ${pattern}
      `)) as unknown as Array<{ seed_url: string; max_pages: number }>
      await check.execute(sql`DELETE FROM assistant_websites WHERE seed_url LIKE ${pattern}`)
      const cap = (name: string) => rows.find((row) => row.seed_url === seed(name))?.max_pages
      return (
        rows.length === 3 &&
        cap('old') === CRAWL_DEFAULT_MAX_PAGES &&
        cap('chosen') === 40 &&
        cap('legacy') === OLD_CRAWL_DEFAULT_MAX_PAGES
      )
    }
  },
}

export const assistantWebsitesCrawlCapBackfill: BatchedBackfill = {
  name: 'assistant-websites-crawl-cap',
  requiresMigration: WEBSITES_REQUIRE_MIGRATION,
  ...crawlCapWalk,
  followUp: { queue: 'ticket-frt-reconcile', delayMs: 60 * 60_000, ...crawlCapWalk },
}
