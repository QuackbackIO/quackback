/** The timeline, public state, subscriber event and run checkpoint commit
 * together. A retry can see either all of them or none of them. */
import type { StatusIncidentId } from '@quackback/ids'
import type { SQL } from 'drizzle-orm'
import {
  db,
  eq,
  desc,
  statusIncidentUpdates,
  statusMonitorDowntimes,
  workflowRuns,
  type Transaction,
  type WorkflowRun,
} from '@/lib/server/db'
import { sameDown, type WorkflowDown } from '@/lib/server/domains/status/status.monitor-recovery'
import type { PostIncidentUpdateInput } from '@/lib/server/domains/status/status.types'
import { retryOnDeadlock } from '@/lib/server/utils'
import { finishAction, runningClaim } from './workflow-checkpoint'
import { logRunEvent } from './workflow-run-events'
import type { DispatchProgress } from './workflow-dispatch-progress'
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
  // Only a known update from this run or its original dispatch can be current.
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

export async function publishCurrentUpdate(
  run: WorkflowRun,
  index: number,
  trigger: StatusTrigger,
  target: StatusIncidentId | WorkflowDown | undefined,
  input: PostIncidentUpdateInput,
  previousUpdateId?: string,
  progress?: DispatchProgress
) {
  const { advancesIncidentStatus, postedByPerson, updateIncidentIfCurrent } =
    await import('@/lib/server/domains/status/status.service')
  return commitStatusEffect(run, index, async (tx) => {
    let id: StatusIncidentId
    let outage: SQL | undefined
    if (typeof target === 'string') id = target
    else {
      // An Up event can arrive before the recovered incident is posted.
      if (!trigger.downtimeId) throw new Error('The incident is not posted')
      outage = target ? sameDown(target) : eq(statusMonitorDowntimes.id, trigger.downtimeId)
      const [row] = await tx
        .select({ incidentId: statusMonitorDowntimes.incidentId })
        .from(statusMonitorDowntimes)
        .where(outage)
      if (!row?.incidentId) throw new Error('The incident is not posted')
      id = row.incidentId
    }
    const updateId = await updateIncidentIfCurrent(
      tx,
      id,
      input,
      { type: 'service', displayName: WORKFLOW_EVENT_SOURCE, service: WORKFLOW_EVENT_SOURCE },
      async (incident) => {
        // Look again under the incident lock. Locking the downtime here could
        // deadlock with a recovery, which takes the two in the other order.
        if (outage) {
          const [row] = await tx
            .select({
              incidentId: statusMonitorDowntimes.incidentId,
              endedAt: statusMonitorDowntimes.endedAt,
            })
            .from(statusMonitorDowntimes)
            .where(outage)
          if (row?.incidentId !== id) throw new Error('The incident is not posted')
          if (!target) {
            // A resumed downtime can rejoin the same incident without a timeline update.
            const { endedAt } = trigger.event.data as { endedAt?: string }
            if (!endedAt || row.endedAt?.getTime() !== Date.parse(endedAt)) return false
          }
        }
        if (
          incident.detailsEditedAt &&
          incident.detailsEditedAt.getTime() > Date.parse(trigger.event.timestamp)
        )
          return false
        let expected = previousUpdateId
        if (trigger.event.type === 'status.incident_created') {
          const original = trigger.event.data.incident
          if (incident.title !== original.title || incident.impact !== original.impact) return false
          // Two rules responding to the same publication may advance an
          // incident in sequence. Never infer that from status alone. The
          // exact update must still be the latest under the incident lock.
          if (!expected && advancesIncidentStatus(incident.status, input.status)) {
            expected = await progress?.lastIncidentUpdate(tx)
          }
          if (!expected && incident.status !== original.status) return false
        }
        return currentTimeline(tx, id, trigger, postedByPerson(incident), expected)
      }
    )
    if (updateId && trigger.event.type === 'status.incident_created') {
      await progress?.recordIncidentUpdate(tx, updateId)
    }
    return updateId ? { updateId } : { skipped: 'incident_changed' }
  })
}

type StatusEffect = {
  updateId?: string | null
  skipped?:
    | 'incident_changed'
    | 'already_posted'
    | 'already_notified'
    | 'monitor_recovered:notify_team'
    | 'monitor_recovered:post_to_chat'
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
      const receipt = updateId
        ? { statusUpdateId: updateId, statusUpdateIndex: index }
        : { statusUpdateIndex: null }
      if (!(await finishAction(committed, index, receipt, tx)))
        throw new Error('Lost status workflow claim')
      return { cursor: committed.cursor, updateId }
    })
  )
}
