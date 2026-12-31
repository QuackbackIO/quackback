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
 * - A group's shared incident is one decision, led by its first monitor to
 *   go Down, listing every monitor a Post shows Down; its post time is the
 *   group draft's.
 */
import type { StatusComponentId, StatusGroupDraftId, StatusIncidentId } from '@quackback/ids'
import {
  and,
  db,
  eq,
  inArray,
  isNull,
  statusComponents,
  statusGroupDrafts,
  statusIncidents,
  statusMonitorDowntimes,
  statusMonitorState,
  type StatusPostBlockedReason,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { deriveImpact } from '@/lib/shared/status-calc'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import { postBody, postTitle, publicNameOf } from './status.monitor-draft'
import { draftMembers, draftPostWords, isPending } from './status.monitor-group'
import { shownHold } from './status.monitor-held'
import { monitorPublicWords, type MonitorPublicWords } from './status.monitor-words'
import { countActiveSubscribersForComponents } from './status.subscription'
import type { StatusComponentRow } from './status.types'

export type OverviewMonitorState = 'up' | 'down' | 'paused' | 'pending' | 'manual'

export interface OverviewMonitor {
  id: StatusComponentId
  name: string
  /** The status the public page shows for it. */
  status: StatusComponentRow['status']
  state: OverviewMonitorState
  /** When the shown state began (a Down counts from its downtime's first failed check); null for a Manual service or before any check. */
  since: string | null
  /** Why an open downtime failed; null without one. */
  rootCause: string | null
}

export interface OverviewDecision {
  downtimeId: string
  componentId: StatusComponentId
  /** The monitor's Friendly name, as the team sees it before Post. */
  name: string
  /**
   * A group's shared incident: the Friendly name of every monitor a Post
   * shows Down. Empty for a monitor's own incident.
   */
  monitors: string[]
  startedAt: string
  postAt: string | null
  /**
   * Why it does not post by itself: the unattended post guard's hold, or the
   * one it will get at its deadline when it can only wait for a person.
   * Null when it is not held.
   */
  postBlockedReason: StatusPostBlockedReason | null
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
        postBlockedReason: statusMonitorDowntimes.postBlockedReason,
        draftTitle: statusMonitorDowntimes.draftTitle,
        draftBody: statusMonitorDowntimes.draftBody,
        reopenIncidentId: statusMonitorDowntimes.reopenIncidentId,
        groupDraftId: statusMonitorDowntimes.groupDraftId,
        firstUpAt: statusComponents.firstUpAt,
      })
      .from(statusMonitorDowntimes)
      .innerJoin(statusComponents, eq(statusComponents.id, statusMonitorDowntimes.componentId))
      .where(
        and(
          componentReadFilter('team'),
          inArray(statusMonitorDowntimes.componentId, checked),
          isNull(statusMonitorDowntimes.endedAt)
        )
      ),
  ])
  const stateById = new Map(states.map((s) => [s.componentId, s]))
  const openById = new Map(open.map((d) => [d.componentId, d]))

  const monitors = components.map((c): OverviewMonitor => {
    const state = stateOf(c, stateById.get(c.id)?.state)
    // A Down counts from the downtime's start, the clock the decision card and
    // the incident use, not from when the monitor confirmed it.
    const since =
      state === 'paused'
        ? c.pausedAt
        : state === 'manual'
          ? null
          : state === 'down'
            ? (openById.get(c.id)?.startedAt ?? stateById.get(c.id)?.stateChangedAt ?? null)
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
  const seenDrafts = new Set<string>()
  const waiting = open
    .filter((d) => d.state === 'not_posted' && byId.get(d.componentId)?.visibility !== 'hidden')
    .sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())
    // A group's shared incident once, led by its first monitor to go Down.
    .filter((d) => {
      if (!d.groupDraftId) return true
      if (seenDrafts.has(d.groupDraftId)) return false
      seenDrafts.add(d.groupDraftId)
      return true
    })
  const reopenIds = waiting
    .map((d) => d.reopenIncidentId)
    .filter((id): id is StatusIncidentId => id !== null)
  const words = await monitorPublicWords()
  const groups = new Map(
    await Promise.all(
      [...seenDrafts].map(
        async (id) => [id, await groupDecision(id as StatusGroupDraftId, words)] as const
      )
    )
  )
  const [reopenable, recipients] = await Promise.all([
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
    Promise.all(
      waiting.map((d) =>
        countActiveSubscribersForComponents(
          (d.groupDraftId && groups.get(d.groupDraftId)?.componentIds) || [d.componentId]
        )
      )
    ),
  ])
  const reopenTitle = new Map(reopenable.map((i) => [i.id, i.title]))

  const decisions = waiting.map((d, i): OverviewDecision => {
    const monitor = byId.get(d.componentId)!
    const group = d.groupDraftId ? groups.get(d.groupDraftId) : undefined
    if (group) {
      return {
        downtimeId: d.id,
        componentId: d.componentId,
        name: monitor.name,
        monitors: group.names,
        startedAt: toIsoString(d.startedAt),
        postAt: toIsoStringOrNull(group.postAt),
        postBlockedReason: group.postBlockedReason,
        rootCause: d.rootCause,
        recipients: recipients[i],
        preview: group.preview,
      }
    }
    const reopened = d.reopenIncidentId ? reopenTitle.get(d.reopenIncidentId) : undefined
    return {
      downtimeId: d.id,
      componentId: d.componentId,
      name: monitor.name,
      monitors: [],
      startedAt: toIsoString(d.startedAt),
      postAt: toIsoStringOrNull(d.postAt),
      postBlockedReason: shownHold(d.postBlockedReason, [
        { checkType: monitor.checkType, firstUpAt: d.firstUpAt },
      ]),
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

/**
 * A group's shared incident as one decision: its monitors a Post shows Down,
 * when the draft posts, and what a Post publishes: the draft's words, the
 * resolved incident it reopens, or, once posted, the update adding the
 * monitors that went Down since.
 */
async function groupDecision(draftId: StatusGroupDraftId, words: MonitorPublicWords) {
  const [draft] = await db.select().from(statusGroupDrafts).where(eq(statusGroupDrafts.id, draftId))
  if (!draft) return undefined
  const members = await draftMembers(db, draftId)
  const down = members.filter(isPending)
  const incidentId = draft.incidentId ?? draft.reopenIncidentId
  const [incident] = incidentId
    ? await db
        .select({ title: statusIncidents.title, status: statusIncidents.status })
        .from(statusIncidents)
        .where(and(eq(statusIncidents.id, incidentId), isNull(statusIncidents.deletedAt)))
    : []
  const joins = !!draft.incidentId && !!incident && incident.status !== 'resolved'
  const reopens = !draft.incidentId && incident?.status === 'resolved'
  const draftWords = await draftPostWords(draft, members, words)
  const names = down.map((m) => publicNameOf(m.monitor))
  return {
    componentIds: down.map((m) => m.monitor.id),
    names: down.map((m) => m.monitor.name),
    postAt: draft.postAt,
    postBlockedReason: shownHold(
      draft.postBlockedReason,
      down.map((m) => m.monitor)
    ),
    preview: {
      title: joins || reopens ? incident!.title : draftWords.title,
      body: joins ? words.alsoAffecting(names) : reopens ? words.returned() : draftWords.body,
      impact: deriveImpact(down.map((m) => m.monitor.downStatus)),
      serviceName: words.list(names),
      reopens,
    },
  }
}
