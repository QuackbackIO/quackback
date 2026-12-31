import { db, sql, type WorkflowRun } from '@/lib/server/db'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { enqueueJob, type JobSqlExecutor } from '@/lib/server/jobs/job-queue'
import { readCursor, workflowWaitJobId } from './workflow-wait-queue'

// Workers that predate ratingOnFile treat every workflow-wait job as a timer.
// Give new scores a queue only compatible workers know how to claim.
export async function scheduleRatingResume(
  runId: string,
  waitSeq: number,
  executor: JobSqlExecutor
): Promise<void> {
  await enqueueJob({
    executor,
    queue: 'workflow-rating',
    payload: { runId, waitSeq },
    dedupeKey: workflowWaitJobId(runId, waitSeq),
    maxAttempts: 3,
  })
}

/** An answer is already recorded on these waits. Only the matching job
 * may resume one, including jobs written before the queues were split.
 * Read the whole batch with one lookup and check the payload as well as the
 * dedupe key, so a different wait cannot keep a broken job alive. */
export async function activeRatingResumes(runs: WorkflowRun[]) {
  const keys = new Map<string, WorkflowRun>()
  for (const run of runs) {
    const cursor = readCursor(run)
    if (cursor.ratingOnFile != null) keys.set(workflowWaitJobId(run.id, cursor.waitSeq), run)
  }
  const active = new Set<WorkflowRun['id']>()
  if (!keys.size) return active
  const result = await db.execute(sql`
    SELECT dedupe_key, payload->>'runId' AS run, payload->'waitSeq' AS seq
    FROM job_queue
    WHERE queue IN ('workflow-rating', 'workflow-wait')
      AND status IN ('pending', 'running')
      AND dedupe_key IN (${sql.join(
        [...keys.keys()].map((key) => sql`${key}`),
        sql`, `
      )})
  `)
  for (const row of getExecuteRows<{ dedupe_key: string; run: string; seq: number }>(result)) {
    const run = keys.get(row.dedupe_key)
    if (run && row.run === run.id && row.seq === readCursor(run).waitSeq) active.add(run.id)
  }
  return active
}

// The original queue can still contain saved scores. Both readers must use
// the same wait sequence, claim and crash recovery logic.
export { runWorkflowWait as runWorkflowRating } from './workflow-wait-queue'
