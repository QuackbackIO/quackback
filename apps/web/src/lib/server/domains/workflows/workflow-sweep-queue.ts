/**
 * Workflow run sweeper — a five-minute job that reconciles runs stranded
 * outside a durable wait boundary (see sweepWorkflowRuns): a crashed process's
 * stale 'running' rows, and 'waiting' rows whose durable timer went missing.
 *
 * Runs on the Postgres job queue (`lib/server/jobs`). Schedule and retry policy
 * live in `jobs/definitions.ts`. The sweep module is imported statically so
 * `primeJobHandlers()` loads it outside any workspace scope — see
 * sla-breach-sweep-queue.ts for why that matters.
 */
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { sweepWorkflowRuns } from './workflow-sweep'

export async function runWorkflowSweep(job: ClaimedJob): Promise<void> {
  await sweepWorkflowRuns(new Date(), job)
}

/** One pass with an explicit clock (see runSlaBreachSweepAt). */
export async function runWorkflowSweepAt(now: Date) {
  return sweepWorkflowRuns(now)
}
