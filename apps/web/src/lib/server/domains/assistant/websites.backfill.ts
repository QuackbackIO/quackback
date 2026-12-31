/**
 * The startup backfill that gives the web pages stored before websites
 * existed a website (`assistant_websites`), grouped by host as the Websites
 * list showed them.
 *
 * Each batch takes the pages in its id range with no website, groups them by
 * host and puts each group in its host's website, made on first sight under a
 * `backfill_key` of the host so a host whose pages span batches lands in one
 * website. Every batch folds its pages into the website it joins:
 *
 * - **Availability only narrows.** The website's own flags (what a page it adds
 *   would get) are the AND of its pages, so no sync can put a new page in
 *   front of an assistant one of the old pages was kept from. Each page keeps
 *   its own flags; retrieval reads only those, so answers do not change.
 * - **Last synced** is the newest page's fetch time, so the weekly sync of a
 *   workspace's websites spreads over the week by age.
 * - **One page is a page; two make a site.**
 * - **Refresh only.** These websites re-read their pages and never follow
 *   links: the path filters they were crawled with were never stored.
 *
 * A page an older replica stores during a rolling deploy has no website
 * either, so a follow-up walks the table again about an hour later. The
 * admin list shows a page with no website under its host until then.
 */
import { sql, type SQLWrapper } from 'drizzle-orm'
import {
  assistantWebSources,
  assistantWebsites,
  eq,
  inArray,
  and,
  isNull,
  type Transaction,
} from '@/lib/server/db'
import type { AssistantWebSourceId } from '@quackback/ids'
import type {
  BackfillDb,
  BackfillRange,
  BackfillWalk,
  BatchedBackfill,
} from '@/lib/server/backfills/batched'
import { WEBSITES_REQUIRE_MIGRATION } from './website-sync-jobs'

function inRange(column: SQLWrapper, { fromId, toId }: BackfillRange) {
  return sql`${column} <= ${toId}::uuid AND (${fromId}::uuid IS NULL OR ${column} > ${fromId}::uuid)`
}

function hostKey(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}

export async function stepWebsites(tx: Transaction, range: BackfillRange): Promise<void> {
  const w = assistantWebSources
  const pages = await tx
    .select({
      id: w.id,
      url: w.url,
      agent: w.availableToAgent,
      copilot: w.availableToCopilot,
      fetchedAt: w.fetchedAt,
      createdById: w.createdById,
    })
    .from(w)
    .where(sql`${inRange(w.id, range)} AND ${w.websiteId} IS NULL`)
    .orderBy(w.id)
    .for('update')

  const groups = new Map<string, typeof pages>()
  for (const page of pages) {
    const key = hostKey(page.url)
    groups.set(key, [...(groups.get(key) ?? []), page])
  }

  for (const [key, group] of groups) {
    const agent = group.every((page) => page.agent)
    const copilot = group.every((page) => page.copilot)
    const newest = new Date(Math.max(...group.map((page) => page.fetchedAt.getTime())))
    await tx
      .insert(assistantWebsites)
      .values({
        seedUrl: group[0].url,
        mode: 'page',
        maxPages: 1,
        refreshOnly: true,
        availableToAgent: agent,
        availableToCopilot: copilot,
        lastSyncedAt: newest,
        backfillKey: key,
        createdById: group[0].createdById,
      })
      .onConflictDoNothing({
        target: assistantWebsites.backfillKey,
        where: sql`${assistantWebsites.backfillKey} IS NOT NULL`,
      })
    const [site] = await tx
      .select()
      .from(assistantWebsites)
      .where(eq(assistantWebsites.backfillKey, key))
      .for('update')
    const ids = group.map((page) => page.id as AssistantWebSourceId)
    await tx
      .update(w)
      .set({ websiteId: site.id })
      .where(and(inArray(w.id, ids), isNull(w.websiteId)))
    const [{ pages: total }] = await tx
      .select({ pages: sql<number>`count(*)::int` })
      .from(w)
      .where(eq(w.websiteId, site.id))
    await tx
      .update(assistantWebsites)
      .set({
        availableToAgent: site.availableToAgent && agent,
        availableToCopilot: site.availableToCopilot && copilot,
        lastSyncedAt: site.lastSyncedAt && site.lastSyncedAt > newest ? site.lastSyncedAt : newest,
        mode: total > 1 ? 'site' : 'page',
        maxPages: Math.max(site.maxPages, total),
      })
      .where(eq(assistantWebsites.id, site.id))
  }
}

/**
 * Two pages of one host, one kept from the Agent: they must share one
 * refresh-only whole-site website whose Agent flag is off. The rows are
 * committed to a shared database, so the check removes them (the pages go
 * with the website).
 */
const websitesWalk: BackfillWalk = {
  table: 'assistant_web_sources',
  batchSize: 100,
  pauseMs: 50,
  step: stepWebsites,
  fixture: async (db) => {
    const host = `backfill-${crypto.randomUUID()}.example.com`
    const values = (path: string, agent: boolean) => ({
      url: `https://${host}${path}`,
      title: path,
      content: `page ${path}`,
      // Disabled, so no retrieval suite sharing the database can match it.
      enabled: false,
      availableToAgent: agent,
      fetchedAt: new Date(),
    })
    await db.insert(assistantWebSources).values([values('/a', true), values('/b', false)])
    return async (check: BackfillDb) => {
      const rows = (await check.execute(sql`
        SELECT s.mode, s.refresh_only, s.available_to_agent, s.available_to_copilot,
          (SELECT count(*)::int FROM assistant_web_sources p WHERE p.website_id = s.id) AS pages,
          (SELECT count(*)::int FROM assistant_web_sources p
            WHERE p.website_id = s.id AND p.available_to_agent) AS agent_pages
        FROM assistant_websites s WHERE s.backfill_key = ${host}
      `)) as unknown as Array<{
        mode: string
        refresh_only: boolean
        available_to_agent: boolean
        available_to_copilot: boolean
        pages: number
        agent_pages: number
      }>
      await check.execute(sql`DELETE FROM assistant_websites WHERE backfill_key = ${host}`)
      await check.execute(
        sql`DELETE FROM assistant_web_sources WHERE url LIKE ${`https://${host}/%`}`
      )
      const [site] = rows
      return (
        rows.length === 1 &&
        site.mode === 'site' &&
        site.refresh_only &&
        !site.available_to_agent &&
        site.available_to_copilot &&
        site.pages === 2 &&
        site.agent_pages === 1
      )
    }
  },
}

export const assistantWebsitesBackfill: BatchedBackfill = {
  name: 'assistant-websites',
  requiresMigration: WEBSITES_REQUIRE_MIGRATION,
  ...websitesWalk,
  followUp: { queue: 'ticket-frt-reconcile', delayMs: 60 * 60_000, ...websitesWalk },
}
