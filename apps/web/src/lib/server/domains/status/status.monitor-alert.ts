/**
 * Reading a monitor alert, and who gets it.
 *
 * A monitor event carries ids and the facts of its moment; the alert is read
 * here at delivery, from the team's view of the monitor (hidden monitors
 * included), so a late delivery tells where the incident stands now: a Down
 * alert delivered after its incident posted says it posted, under the public
 * title (one name per stage).
 *
 * A monitor in a group's shared incident reads the group draft's post time
 * and hold, and what a Post of the group publishes. The Down alert of a
 * monitor that went Down after another one of its group is a follow-up
 * ("Also down"): the group's incident is already on its way.
 *
 * Recipients follow the monitor's Down alerts or Up alerts setting. Null is
 * the default: every teammate who manages the status page. A chosen list is
 * kept to the teammates who can still act on the status page (manage or
 * publish), so a removed or demoted person stops hearing. An empty list
 * turns the alert off.
 */
import type {
  PrincipalId,
  StatusComponentId,
  StatusIncidentId,
  StatusMonitorDowntimeId,
  UserId,
} from '@quackback/ids'
import {
  and,
  db,
  eq,
  inArray,
  principal,
  statusComponentGroups,
  statusComponents,
  statusGroupDrafts,
  statusIncidents,
  statusMonitorDowntimes,
} from '@/lib/server/db'
import { componentReadFilter } from '@/lib/server/policy/status'
import { draftMembers, draftPostWords } from './status.monitor-group'
import { permissionsForPrincipals } from '@/lib/server/policy/permissions'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  LASTING_HOLD_REASONS,
  MONITOR_ALERT_KIND,
  isMonitorAlertEvent,
  monitorAlertAudience,
  monitorIncidentPath,
  monitorPath,
  type MonitorAlert,
} from '@/lib/shared/status-monitor-alert'

type Payload = Record<string, unknown>

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null)
const iso = (value: Date | null | undefined): string | null => value?.toISOString() ?? null

/**
 * The alert for a monitor event, or null: for any other event, and for a
 * monitor that no longer exists.
 */
export async function loadMonitorAlert(event: {
  type: string
  data: unknown
}): Promise<MonitorAlert | null> {
  if (!isMonitorAlertEvent(event.type)) return null
  const kind = MONITOR_ALERT_KIND[event.type]
  const data = (event.data ?? {}) as Payload
  const componentId = str(data.componentId)
  if (!componentId) return null

  const [monitor] = await db
    .select()
    .from(statusComponents)
    .where(
      and(eq(statusComponents.id, componentId as StatusComponentId), componentReadFilter('team'))
    )
  if (!monitor) return null

  const downtimeId = str(data.downtimeId)
  const [downtime] = downtimeId
    ? await db
        .select()
        .from(statusMonitorDowntimes)
        .where(
          and(
            eq(statusMonitorDowntimes.id, downtimeId as StatusMonitorDowntimeId),
            eq(statusMonitorDowntimes.componentId, monitor.id)
          )
        )
    : []

  // A group's shared incident: its decisions are the draft's.
  const [draft] = downtime?.groupDraftId
    ? await db
        .select({ draft: statusGroupDrafts, groupName: statusComponentGroups.name })
        .from(statusGroupDrafts)
        .leftJoin(statusComponentGroups, eq(statusComponentGroups.id, statusGroupDrafts.groupId))
        .where(eq(statusGroupDrafts.id, downtime.groupDraftId))
    : []
  const postAt = draft ? draft.draft.postAt : downtime?.postAt
  const blockedReason = draft ? draft.draft.postBlockedReason : downtime?.postBlockedReason
  const groupTitle = draft
    ? (await draftPostWords(draft.draft, await draftMembers(db, draft.draft.id))).title
    : null

  const incidentId = downtime?.incidentId ?? str(data.incidentId)
  const [incident] = incidentId
    ? await db
        .select({ title: statusIncidents.title })
        .from(statusIncidents)
        .where(eq(statusIncidents.id, incidentId as StatusIncidentId))
    : []

  const postedBy = downtime?.postedBy ?? str(data.postedBy)
  const [poster] =
    postedBy && kind === 'posted'
      ? await db
          .select({ name: principal.displayName })
          .from(principal)
          .where(eq(principal.id, postedBy as PrincipalId))
      : []

  const hidden = monitor.visibility === 'hidden'
  const posted = downtime?.state === 'posted' || kind === 'posted' || kind === 'auto_posted'
  const incidentTitle = posted ? (incident?.title ?? null) : null
  const neverUp = monitor.firstUpAt === null
  const lastingHold = (LASTING_HOLD_REASONS as readonly string[]).includes(blockedReason ?? '')
  const willPost =
    kind === 'down' &&
    !!downtime &&
    downtime.state === 'not_posted' &&
    downtime.endedAt === null &&
    !hidden &&
    !neverUp &&
    !lastingHold

  return {
    kind,
    componentId: monitor.id,
    downtimeId: downtime?.id ?? null,
    // An Up names the monitor: the incident title describes the outage ("X is down").
    name: kind === 'up' ? monitor.name : (incidentTitle ?? monitor.name),
    friendlyName: monitor.name,
    incidentTitle,
    posted,
    hidden,
    startedAt: iso(downtime?.startedAt) ?? str(data.startedAt),
    confirmedAt: iso(downtime?.confirmedAt) ?? str(data.confirmedAt),
    postAt: willPost ? iso(postAt) : null,
    neverUp,
    rootCause: downtime?.rootCause ?? str(data.rootCause),
    statusPageShows: hidden ? null : monitor.status,
    ifPosted:
      hidden || posted
        ? null
        : {
            status: monitor.downStatus,
            title: groupTitle ?? downtime?.draftTitle ?? monitor.publicName ?? monitor.name,
          },
    postedAt: iso(downtime?.postedAt),
    postedByName: poster?.name ?? null,
    emailed: data.emailed === true,
    emailCapReached: data.emailCapReached === true,
    reopened: data.reopened === true,
    pastIncident: data.pastIncident === true,
    blockedReason: str(data.reason),
    endedAt: str(data.endedAt),
    incidentResolved:
      typeof data.incidentResolved === 'boolean' && data.incidentId ? data.incidentResolved : null,
    autoPosts: typeof data.autoPosts === 'number' ? data.autoPosts : null,
    windowMinutes: typeof data.windowMinutes === 'number' ? data.windowMinutes : null,
    certExpiresAt: kind === 'cert_expiring' ? str(data.expiresAt) : null,
    certDaysLeft:
      kind === 'cert_expiring' && typeof data.daysLeft === 'number' ? data.daysLeft : null,
    path: downtime ? monitorIncidentPath(downtime.id) : monitorPath(monitor.id),
    group: draft ? (draft.groupName ?? null) : null,
    alsoDown: kind === 'down' && !!draft && data.joinedGroup === true,
  }
}

/**
 * Whether a monitor event alerts anyone at all. An Up from Pending (the
 * first Up after set up) closes no downtime and is not a recovery.
 */
export function isAlerting(alert: MonitorAlert): boolean {
  return alert.kind !== 'up' || alert.downtimeId !== null
}

export interface AlertRecipient {
  principalId: PrincipalId
  userId: UserId | null
}

/** The teammates who get this alert, per the monitor's Down alerts or Up alerts setting. */
export async function monitorAlertRecipients(alert: MonitorAlert): Promise<AlertRecipient[]> {
  const [monitor] = await db
    .select({
      down: statusComponents.downAlertRecipients,
      up: statusComponents.upAlertRecipients,
    })
    .from(statusComponents)
    .where(
      and(
        eq(statusComponents.id, alert.componentId as StatusComponentId),
        componentReadFilter('team')
      )
    )
  if (!monitor) return []
  const chosen = monitorAlertAudience(alert.kind) === 'up' ? monitor.up : monitor.down
  if (chosen !== null && chosen.length === 0) return []

  const people = await db
    .select({ id: principal.id, role: principal.role, userId: principal.userId })
    .from(principal)
    .where(
      and(
        eq(principal.type, 'user'),
        inArray(principal.role, ['admin', 'member']),
        chosen === null ? undefined : inArray(principal.id, chosen as PrincipalId[])
      )
    )
  const held = await permissionsForPrincipals(
    people.map((p) => ({ id: p.id, role: p.role as 'admin' | 'member' }))
  )
  return people
    .filter((p) => {
      const perms = held.get(p.id)
      if (!perms) return false
      if (chosen === null) return perms.has(PERMISSIONS.STATUS_PAGE_MANAGE)
      return perms.has(PERMISSIONS.STATUS_PAGE_MANAGE) || perms.has(PERMISSIONS.STATUS_PAGE_PUBLISH)
    })
    .map((p) => ({ principalId: p.id, userId: p.userId as UserId | null }))
}
