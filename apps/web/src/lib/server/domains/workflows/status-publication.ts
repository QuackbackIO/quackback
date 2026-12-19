/** The timeline, public state, subscriber event and run checkpoint commit
 * together. A retry can see either all of them or none of them. */
import type { StatusIncidentId } from '@quackback/ids'
import {
  db,
  eq,
  desc,
  sql,
  statusIncidentUpdates,
  workflowRuns,
  type Transaction,
  type WorkflowRun,
} from '@/lib/server/db'
import type { PostIncidentUpdateInput } from '@/lib/server/domains/status/status.types'
import { retryOnDeadlock } from '@/lib/server/utils'
import { getExecuteRows } from '@/lib/server/utils/execute-rows'
import { checkpoint, finishAction, runningClaim } from './workflow-checkpoint'
import { logRunEvent } from './workflow-run-events'
import { WORKFLOW_EVENT_SOURCE, type StatusTrigger } from './status-trigger'

// Check update identity as well as state. An operator can publish a newer
// message without changing the incident's status, or reopen and resolve it.
async function currentTimeline(
  tx: Transaction,
  id: StatusIncidentId,
  trigger: StatusTrigger,
  humanPost: boolean,
  previousUpdateId?: string
) {
  const [latest, prior] = await tx
    .select({
      id: statusIncidentUpdates.id,
      createdAt: statusIncidentUpdates.createdAt,
    })
    .from(statusIncidentUpdates)
    .where(eq(statusIncidentUpdates.incidentId, id))
    .orderBy(desc(statusIncidentUpdates.createdAt), desc(statusIncidentUpdates.id))
    .limit(2)
  if (!latest) return false
  // A sequence of updates in the same workflow may advance its own timeline.
  if (previousUpdateId) return previousUpdateId === latest.id
  const { event } = trigger
  if (event.type === 'status.incident_created') return !prior
  if (event.type === 'status.incident_updated' && event.data.updateId) {
    return event.data.updateId === latest.id
  }
  const triggeredAt = Date.parse(event.timestamp)
  // An earlier step may have published this outage. A teammate publishing
  // it while the Down event was queued takes precedence over that event.
  if (trigger.triggerType === 'status.monitor_down' && !prior)
    return !humanPost || latest.createdAt.getTime() < triggeredAt
  // Older resolutions lack the update ID.
  return latest.createdAt.getTime() <= triggeredAt
}

// Rules matching one event share its dispatch job, and its receipt outlives a
// crash. Each post records itself there in its own commit, so a sibling rule
// (or the retry of one) continues from the newest sibling update. An update
// from anyone else still means the incident changed.
async function siblingUpdate(tx: Transaction, jobId: string) {
  const [row] = getExecuteRows<{ id: string | null }>(
    await tx.execute(sql`SELECT payload #>> '{progress,statusUpdateId}' AS id
      FROM job_queue WHERE id = ${jobId} AND queue = 'workflow-dispatch'`)
  )
  return row?.id ?? undefined
}

async function recordSiblingUpdate(tx: Transaction, jobId: string, updateId: string) {
  await tx.execute(sql`UPDATE job_queue
    SET payload = jsonb_set(payload, '{progress}',
      coalesce(payload->'progress', '{}'::jsonb) || jsonb_build_object('statusUpdateId', ${updateId}::text))
    WHERE id = ${jobId} AND queue = 'workflow-dispatch'`)
}

export async function publishCurrentUpdate(
  run: WorkflowRun,
  index: number,
  trigger: StatusTrigger,
  id: StatusIncidentId,
  input: PostIncidentUpdateInput,
  previousUpdateId?: string
) {
  const { postedByPerson, updateIncidentIfCurrent } =
    await import('@/lib/server/domains/status/status.service')
  const jobId = checkpoint(run)?.jobId
  return commitStatusEffect(run, index, async (tx) => {
    const updateId = await updateIncidentIfCurrent(
      tx,
      id,
      input,
      { type: 'service', displayName: WORKFLOW_EVENT_SOURCE, service: WORKFLOW_EVENT_SOURCE },
      async (incident) => {
        // Read under the incident lock, after any sibling's post committed.
        const previous = (jobId && (await siblingUpdate(tx, jobId))) || previousUpdateId
        if (
          incident.detailsEditedAt &&
          incident.detailsEditedAt.getTime() > Date.parse(trigger.event.timestamp)
        )
          return false
        if (trigger.event.type === 'status.incident_created') {
          const original = trigger.event.data.incident
          if (incident.title !== original.title || incident.impact !== original.impact) return false
          if (!previous && incident.status !== original.status) return false
        }
        return currentTimeline(tx, id, trigger, postedByPerson(incident), previous)
      }
    )
    if (!updateId) return { skipped: 'incident_changed' }
    if (jobId) await recordSiblingUpdate(tx, jobId, updateId)
    return { updateId }
  })
}

type StatusEffect = {
  updateId?: string | null
  skipped?: 'incident_changed' | 'already_notified'
}

/** The transaction includes the effect (or its skip reason) and the
 * cursor. A retry must see either both or neither. */
export function commitStatusEffect(
  run: WorkflowRun,
  index: number,
  perform: (tx: Transaction) => Promise<StatusEffect>
) {
  return retryOnDeadlock(() =>
    db.transaction(async (tx) => {
      const [claim] = await tx
        .select({ id: workflowRuns.id })
        .from(workflowRuns)
        .where(runningClaim(run))
        .for('update')
      if (!claim) return null
      const { updateId, skipped } = await perform(tx)
      if (skipped) await logRunEvent(run.id, run.workflowId, null, `status_skipped:${skipped}`, tx)
      // A serialization retry must start with the old token.
      const committed = { ...run }
      const receipt = updateId ? { statusUpdateId: updateId } : {}
      if (!(await finishAction(committed, index, receipt, tx)))
        throw new Error('Lost status workflow claim')
      return { cursor: committed.cursor, updateId }
    })
  )
}
