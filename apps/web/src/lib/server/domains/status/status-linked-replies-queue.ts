/**
 * The bulk reply to an incident's linked conversations, as a job
 * (`status.linked-replies.ts`). Enqueued on the transaction that resolves the
 * incident, or a resume window after a Not posted incident recovers. The
 * payload names the incident; which links still wait is read when it runs, so
 * a retry sends only what the first attempt did not. Every collaborator is
 * imported statically so `primeJobHandlers()` loads it outside any workspace
 * scope.
 */
import type { StatusIncidentId, StatusMonitorDowntimeId } from '@quackback/ids'
import type { ClaimedJob } from '@/lib/server/jobs/job-queue'
import { TerminalJobError } from '@/lib/server/jobs/definitions'
import { sendLinkedReplies } from './status.linked-replies'

export async function runLinkedRepliesJob(job: ClaimedJob): Promise<void> {
  const { incidentId, downtimeId } = job.payload as {
    incidentId?: StatusIncidentId
    downtimeId?: StatusMonitorDowntimeId
  }
  if (incidentId) await sendLinkedReplies({ incidentId })
  else if (downtimeId) await sendLinkedReplies({ downtimeId })
  else throw new TerminalJobError('linked replies job without an incident')
}
