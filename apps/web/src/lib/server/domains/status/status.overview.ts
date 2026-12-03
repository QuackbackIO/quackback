/**
 * What the admin Overview reads about monitors: each one's state as a person
 * sees it (Up, Down, Paused, Pending, or Manual for a service with no check),
 * since when and why, and one decision per ongoing Not posted incident with a
 * preview of what Post publishes.
 *
 * - The team sees a Not posted incident by the monitor's Friendly name; the
 *   preview uses the public title Post gives it (`postTitle`, `postBody`), or,
 *   when Post reopens a resolved incident, that incident's title and the
 *   "issue has returned" update.
 * - A hidden monitor's incident is never posted, so it is not a decision.
 * - `recipients` counts who Post emails: active subscribers to the whole page
 *   or to this service.
 */
import type { StatusComponentId, StatusIncidentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorState,
} from '@/lib/server/db'
import { deriveImpact } from '@/lib/shared/status-calc'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import { postBody, postTitle } from './status.monitor-post'
import { monitorPublicWords } from './status.monitor-words'
import { countActiveSubscribersForComponents } from './status.subscription'
import type { StatusComponentRow } from './status.types'

export type OverviewMonitorState = 'up' | 'down' | 'paused' | 'pending' | 'manual'

export interface OverviewMonitor {
  id: StatusComponentId
  name: string
  /** The status the public page shows for it. */
  status: StatusComponentRow['status']
  state: OverviewMonitorState
  /** When the shown state began; null for a Manual service or before any check. */
  since: string | null
  /** Why an open downtime failed; null without one. */
  rootCause: string | null
}

export interface OverviewDecision {
  downtimeId: string
  componentId: StatusComponentId
  /** The monitor's Friendly name, as the team sees it before Post. */
  name: string
  startedAt: string
  postAt: string | null
  rootCause: string | null
  recipients: number
  /** What the status page shows once Post publishes it. */
  preview: {
    title: string
    body: string
    impact: ReturnType<typeof deriveImpact>
    /** The service as visitors know it. */
    serviceName: string
    /** Post reopens this resolved incident instead of opening a new one. */
    reopens: boolean
  }
}

function stateOf(
  component: Pick<StatusComponentRow, 'checkType' | 'pausedAt'>,
  stored: string | undefined
): OverviewMonitorState {
  if (component.checkType === 'manual') return 'manual'
  if (component.pausedAt) return 'paused'
  return stored === 'up' || stored === 'down' ? stored : 'pending'
}

/** The monitors, in the order given, and the decisions waiting on the team, oldest first. */
export async function getOverviewMonitors(
  components: StatusComponentRow[]
): Promise<{ monitors: OverviewMonitor[]; decisions: OverviewDecision[] }> {
  const checked = components.filter((c) => c.checkType !== 'manual').map((c) => c.id)
  if (checked.length === 0) {
    return {
      monitors: components.map((c) => ({
        id: c.id,
        name: c.name,
        status: c.status,
        state: 'manual',
        since: null,
        rootCause: null,
      })),
      decisions: [],
    }
  }

  const [states, open] = await Promise.all([
    db
      .select({
        componentId: statusMonitorState.componentId,
        state: statusMonitorState.state,
        stateChangedAt: statusMonitorState.stateChangedAt,
      })
      .from(statusMonitorState)
      .where(inArray(statusMonitorState.componentId, checked)),
    db
      .select({
        id: statusMonitorDowntimes.id,
        componentId: statusMonitorDowntimes.componentId,
        startedAt: statusMonitorDowntimes.startedAt,
        state: statusMonitorDowntimes.state,
        rootCause: statusMonitorDowntimes.rootCause,
        postAt: statusMonitorDowntimes.postAt,
        draftTitle: statusMonitorDowntimes.draftTitle,
        draftBody: statusMonitorDowntimes.draftBody,
        reopenIncidentId: statusMonitorDowntimes.reopenIncidentId,
      })
      .from(statusMonitorDowntimes)
      .where(
        and(
          inArray(statusMonitorDowntimes.componentId, checked),
          isNull(statusMonitorDowntimes.endedAt)
        )
      ),
  ])
  const stateById = new Map(states.map((s) => [s.componentId, s]))
  const openById = new Map(open.map((d) => [d.componentId, d]))

  const monitors = components.map((c): OverviewMonitor => {
    const state = stateOf(c, stateById.get(c.id)?.state)
    const since =
      state === 'paused'
        ? c.pausedAt
        : state === 'manual'
          ? null
          : (stateById.get(c.id)?.stateChangedAt ?? null)
    return {
      id: c.id,
      name: c.name,
      status: c.status,
      state,
      since: toIsoStringOrNull(since),
      rootCause: openById.get(c.id)?.rootCause ?? null,
    }
  })

  const byId = new Map(components.map((c) => [c.id, c]))
  const waiting = open
    .filter((d) => d.state === 'not_posted' && byId.get(d.componentId)?.visibility !== 'hidden')
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
  const reopenIds = waiting
    .map((d) => d.reopenIncidentId)
    .filter((id): id is StatusIncidentId => id !== null)
  const [reopenable, recipients, words] = await Promise.all([
    reopenIds.length === 0
      ? []
      : db
          .select({ id: statusIncidents.id, title: statusIncidents.title })
          .from(statusIncidents)
          .where(
            and(
              inArray(statusIncidents.id, reopenIds),
              eq(statusIncidents.status, 'resolved'),
              isNull(statusIncidents.deletedAt)
            )
          ),
    Promise.all(waiting.map((d) => countActiveSubscribersForComponents([d.componentId]))),
    monitorPublicWords(),
  ])
  const reopenTitle = new Map(reopenable.map((i) => [i.id, i.title]))

  const decisions = waiting.map((d, i): OverviewDecision => {
    const monitor = byId.get(d.componentId)!
    const reopened = d.reopenIncidentId ? reopenTitle.get(d.reopenIncidentId) : undefined
    return {
      downtimeId: d.id,
      componentId: d.componentId,
      name: monitor.name,
      startedAt: toIsoString(d.startedAt),
      postAt: toIsoStringOrNull(d.postAt),
      rootCause: d.rootCause,
      recipients: recipients[i],
      preview: {
        title: reopened ?? postTitle(d.draftTitle, monitor, words),
        body: reopened !== undefined ? words.returned() : postBody(d.draftBody, monitor, words),
        impact: deriveImpact([monitor.downStatus]),
        serviceName: monitor.publicName?.trim() || monitor.name,
        reopens: reopened !== undefined,
      },
    }
  })

  return { monitors, decisions }
}
