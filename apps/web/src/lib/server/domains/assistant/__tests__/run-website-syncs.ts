/**
 * Test helper: run the website sync jobs waiting in the queue, as the job
 * runner would, and mark them done. Adding a whole site queues its crawl, so
 * a test that wants the crawled pages runs the queue after the add.
 */
import { sql } from '@/lib/server/db'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import type { testDb as TestDb } from '@/lib/server/__tests__/db-test-fixture'
import { WEBSITE_SYNC_QUEUE, runWebsiteSyncJob } from '../website-sync-jobs'

/** Runs every waiting website sync job. Returns how many ran. */
export async function runQueuedWebsiteSyncs(db: typeof TestDb): Promise<number> {
  const jobs = (await db.execute(sql`
    SELECT job_id, payload FROM job_queue
    WHERE queue = ${WEBSITE_SYNC_QUEUE} AND status = 'pending'
    ORDER BY created_at, job_id
  `)) as unknown as Array<{ job_id: string; payload: { websiteId: string; runId: string } }>
  let ran = 0
  for (const job of jobs) {
    await runWebsiteSyncJob({ payload: job.payload } as unknown as ClaimedJob)
    await db.execute(sql`UPDATE job_queue SET status = 'succeeded' WHERE job_id = ${job.job_id}`)
    ran += 1
  }
  return ran
}
