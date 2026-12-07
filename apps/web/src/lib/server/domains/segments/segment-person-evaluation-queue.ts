/**
 * The `segment-person-evaluation` job: one person's dynamic segments that were
 * busy when their details changed (`segment-person.evaluation.ts`), tried
 * again off the request.
 */
import type { PrincipalId, SegmentId } from '@quackback/ids'
import { TerminalJobError } from '@/lib/server/jobs/definitions'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { logger } from '@/lib/server/logger'
import { evaluateSegmentsForPrincipal } from './segment-person.evaluation'

const log = logger.child({ component: 'segment-evaluation' })

/** Retryable: a full evaluation still holds a segment this job was handed. */
class SegmentsBusyError extends Error {
  override name = 'SegmentsBusyError'
}

/**
 * Re-evaluate the job's segments for its person. Re-running a settled segment
 * changes nothing, so a retry is safe. A segment still busy fails the attempt,
 * and the queue tries again shortly.
 */
export async function runSegmentPersonEvaluation(job: ClaimedJob): Promise<void> {
  const { principalId, segmentIds } = job.payload as {
    principalId?: string
    segmentIds?: string[]
  }
  if (!principalId || !Array.isArray(segmentIds)) {
    throw new TerminalJobError('segment person evaluation job carried no person or segments')
  }
  const { added, removed, busy } = await evaluateSegmentsForPrincipal(
    principalId as PrincipalId,
    segmentIds as SegmentId[]
  )
  if (added.length > 0 || removed.length > 0) {
    log.info(
      { principal_id: principalId, added, removed, trigger: 'deferred' },
      'segments re-evaluated after a person changed'
    )
  }
  if (busy.length > 0) {
    throw new SegmentsBusyError(`${busy.length} of ${segmentIds.length} segments still busy`)
  }
}
