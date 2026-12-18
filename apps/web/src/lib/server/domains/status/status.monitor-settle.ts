/**
 * What a posted monitor incident does when its monitor comes back Up: it
 * resolves when it still resolves itself, and the page shows the monitor Up
 * again. A group's shared incident resolves only once every monitor it
 * posted is Up. Called by the Up transition (status.monitor-downtime.ts).
 */
import type { StatusComponentId, StatusGroupDraftId, StatusIncidentId } from '@quackback/ids'
import {
  and,
  asc,
  eq,
  isNull,
  statusComponents,
  statusGroupDrafts,
  statusIncidentComponents,
  statusIncidents,
  statusMonitorDowntimes,
  type Transaction,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { publicNameOf } from './status.monitor-draft'
import { monitorPublicWords, type MonitorPublicWords } from './status.monitor-words'
import { recompute } from './status.recompute'
import { applyIncidentUpdate } from './status.service'

/**
 * A posted downtime's monitor came back Up. Called by the Up transition with
 * the monitor's state and downtime rows locked; takes the incident row, then
 * the service.
 *
 * - An incident that still resolves itself (`auto_resolve`, no person has
 *   updated or edited it) resolves, with the recovery update. Its Resolved
 *   email follows the usual rules: on when the post emailed, held for an
 *   incident shorter than five minutes.
 * - Otherwise it stays as the team left it, and the Up event says so.
 *
 * Either way the check's published state returns to Up, and the page is
 * recomputed. Returns whether the incident resolved here.
 */
export async function settlePostedRecovery(
  tx: Transaction,
  args: {
    componentId: StatusComponentId
    incidentId: StatusIncidentId | null
    /** The monitors it named, by Name on status page. */
    names: readonly string[]
  },
  words?: MonitorPublicWords
): Promise<boolean> {
  let resolved = false
  if (args.incidentId) {
    const [incident] = await tx
      .select({
        id: statusIncidents.id,
        status: statusIncidents.status,
        autoResolve: statusIncidents.autoResolve,
      })
      .from(statusIncidents)
      .where(and(eq(statusIncidents.id, args.incidentId), isNull(statusIncidents.deletedAt)))
      .for('no key update')
    if (incident && incident.autoResolve && incident.status !== 'resolved') {
      await applyIncidentUpdate(
        tx,
        incident.id,
        {
          status: 'resolved',
          body: recoveryWords(args.names, words ?? (await monitorPublicWords(tx))),
        },
        { principalId: null },
        { type: 'service', displayName: 'monitor' }
      )
      resolved = true
    }
  }
  await settlePublishedUp(tx, args.componentId, args.incidentId)
  return resolved
}

/**
 * A posted group incident's monitor came back Up. Called by the Up
 * transition with the monitor's state and downtime rows locked; takes the
 * draft, then the incident, then the service. The draft lock makes two
 * monitors recovering together decide one after the other, so the second
 * sees the first Up.
 *
 * - Every monitor the draft posted is Up: settle it like a lone monitor's
 *   incident, which resolves when it still resolves itself, naming them all.
 * - Some posted ones are still down: the incident stays open, and while it still
 *   resolves itself this monitor's line on it returns to Operational, so the
 *   page shows it Up.
 */
export async function settleGroupRecovery(
  tx: Transaction,
  args: {
    draftId: StatusGroupDraftId
    componentId: StatusComponentId
    incidentId: StatusIncidentId | null
  }
): Promise<boolean> {
  const { draftId, componentId, incidentId } = args
  await tx
    .select({ id: statusGroupDrafts.id })
    .from(statusGroupDrafts)
    .where(eq(statusGroupDrafts.id, draftId))
    .for('update')
  const members = await tx
    .select({
      endedAt: statusMonitorDowntimes.endedAt,
      state: statusMonitorDowntimes.state,
      name: statusComponents.name,
      publicName: statusComponents.publicName,
    })
    .from(statusMonitorDowntimes)
    .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
    .where(
      and(
        eq(statusMonitorDowntimes.groupDraftId, draftId),
        // The incident is about the monitors it posted: a Not posted one,
        // still down or not, is not on it and never keeps it open.
        eq(statusMonitorDowntimes.state, 'posted'),
        componentReadFilter('team', { includeDeleted: true })
      )
    )
    .orderBy(asc(statusMonitorDowntimes.startedAt))
  if (members.every((m) => m.endedAt !== null)) {
    const words = await monitorPublicWords(tx)
    const names = [
      ...new Set(members.filter((m) => m.state === 'posted').map((m) => publicNameOf(m))),
    ]
    return settlePostedRecovery(tx, { componentId, incidentId, names }, words)
  }
  if (incidentId) {
    const [incident] = await tx
      .select({ status: statusIncidents.status, autoResolve: statusIncidents.autoResolve })
      .from(statusIncidents)
      .where(and(eq(statusIncidents.id, incidentId), isNull(statusIncidents.deletedAt)))
      .for('no key update')
    if (incident?.autoResolve && incident.status !== 'resolved') {
      await tx
        .update(statusIncidentComponents)
        .set({ componentStatus: 'operational' })
        .where(
          and(
            eq(statusIncidentComponents.incidentId, incidentId),
            eq(statusIncidentComponents.componentId, componentId)
          )
        )
    }
  }
  await settlePublishedUp(tx, componentId, incidentId)
  return false
}

function recoveryWords(names: readonly string[], words: MonitorPublicWords): string {
  return names.length === 1 ? words.recovered(names[0]) : words.recoveredAll(names)
}

/** What the check published returns to Up, and the page follows. Components come last. */
export async function settlePublishedUp(
  tx: Transaction,
  componentId: StatusComponentId,
  incidentId: StatusIncidentId | null
): Promise<void> {
  const moved = await tx
    .update(statusComponents)
    .set({ publishedCheckState: 'up' })
    .where(
      and(eq(statusComponents.id, componentId), eq(statusComponents.publishedCheckState, 'down'))
    )
    .returning({ id: statusComponents.id })
  if (moved.length > 0) await recompute(componentId, tx, { source: 'monitor', incidentId })
}
