import { enqueueJob, type JobSqlExecutor } from '@/lib/server/jobs/job-queue'
import { workflowWaitJobId } from './workflow-wait-queue'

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

// The original queue can still contain saved scores. Both readers must use
// the same wait sequence, claim and crash recovery logic.
export { runWorkflowWait as runWorkflowRating } from './workflow-wait-queue'
