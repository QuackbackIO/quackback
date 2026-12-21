/**
 * The public status page's machine-readable reads: `summary.json` (overall
 * status and uptime, each service, what is happening now and what is
 * scheduled) and the status badges.
 *
 * Both read only what the public page shows: services by their Name on
 * status page, filtered by `componentReadFilter('public')` and the viewer's
 * segments (`statusComponentViewFilter`) and the plan's cap, and posted
 * incidents only (an incident row exists only once it is posted). Nothing
 * here reads monitor state, downtimes or root causes, so a Down nobody has
 * posted yet never shows.
 */
import { and, db, eq, statusComponents } from '@/lib/server/db'
import { isTypeId, type StatusComponentId } from '@quackback/ids'
import {
  componentPublicName,
  componentReadFilter,
  statusComponentViewFilter,
} from '@/lib/server/policy/status'
import { ANONYMOUS_ACTOR, type Actor } from '@/lib/server/policy/types'
import {
  overallUptimeRanges,
  weightedUptime,
  type StatusUptimeRange,
} from '@/lib/shared/status-uptime'
import { badgeStateOf, type StatusBadgeInput } from './status.badge'
import { deriveTopLevelStatus } from './status.calc'
import { planVisibleComponentIds } from './status.projection'
import { getStatusPageSnapshot, getUptimeSeries } from './status.public'
import type { PublicStatusIncident, StatusComponentStatus, UptimeRanges } from './status.types'

export interface PublicStatusSummaryComponent {
  id: StatusComponentId
  /** The Name on status page. */
  name: string
  /** The group's name, or null for a service outside any group. */
  group: string | null
  status: StatusComponentStatus
  /** Null when the service's uptime bar is turned off. */
  uptime: UptimeRanges | null
}

export interface PublicStatusSummary {
  status: StatusComponentStatus
  /**
   * The mean of the shown services' uptime over each range, leaving out
   * services with under a day of measured history unless all are that new.
   */
  uptime: UptimeRanges
  components: PublicStatusSummaryComponent[]
  /** Open incidents and maintenance in progress. */
  activeIncidents: PublicStatusIncident[]
  scheduledMaintenance: PublicStatusIncident[]
}

/** The summary as `actor` would see the page. The caller has passed the page's gate. */
export async function getPublicStatusSummary(actor: Actor): Promise<PublicStatusSummary> {
  const snapshot = await getStatusPageSnapshot(actor, { pageDescription: null })
  const rows = [
    ...snapshot.ungroupedComponents.map((component) => ({ component, group: null })),
    ...snapshot.groups.flatMap((g) =>
      g.components.map((component) => ({ component, group: g.name }))
    ),
  ]
  const series = await getUptimeSeries(
    actor,
    rows.filter((r) => r.component.showUptime).map((r) => r.component.id)
  )
  const uptimeById = new Map(series.map((s) => [s.componentId, s.uptime]))

  return {
    status: snapshot.topLevel.status,
    uptime: overallUptimeRanges(series),
    components: rows.map(({ component, group }) => ({
      id: component.id,
      name: component.name,
      group,
      status: component.status,
      uptime: uptimeById.get(component.id) ?? null,
    })),
    activeIncidents: snapshot.activeIncidents,
    scheduledMaintenance: snapshot.upcomingMaintenance,
  }
}

/** The days of history a badge's range reads: the last 24 hours reach into yesterday. */
const RANGE_WINDOW_DAYS: Record<StatusUptimeRange, number> = { h24: 2, d7: 7, d30: 30, d90: 90 }

/** The badge for a page or monitor nobody may read publicly. */
export const UNKNOWN_STATUS_BADGE: StatusBadgeInput = {
  label: 'status',
  state: 'unknown',
  uptimePct: null,
}

/** The services an anonymous visitor sees, as the public page lists them (or the one asked). */
async function anonymousComponents(id?: StatusComponentId) {
  const [rows, planVisible] = await Promise.all([
    db
      .select({
        id: statusComponents.id,
        name: componentPublicName(),
        status: statusComponents.status,
        showUptime: statusComponents.showUptime,
      })
      .from(statusComponents)
      .where(
        and(
          componentReadFilter('public'),
          statusComponentViewFilter(ANONYMOUS_ACTOR),
          id ? eq(statusComponents.id, id) : undefined
        )
      ),
    planVisibleComponentIds(),
  ])
  return planVisible === null ? rows : rows.filter((c) => planVisible.includes(c.id))
}

/**
 * The badge an anonymous visitor's page would give: the whole page's
 * status, or one monitor's when `monitorId` names one they can see, with the
 * uptime over `range` when asked (and the monitor shows its uptime). The
 * whole page's uptime weights each service by the time measured in `range`. A
 * monitor they cannot see, or that does not exist, is Unknown, exactly as if
 * the page were closed. The caller has passed the anonymous page gate.
 */
export async function getStatusBadge(
  monitorId: string | null,
  range: StatusUptimeRange | null
): Promise<StatusBadgeInput> {
  if (monitorId === null) {
    const components = await anonymousComponents()
    const status = deriveTopLevelStatus(components.map((c) => c.status))
    const series = range
      ? await getUptimeSeries(
          ANONYMOUS_ACTOR,
          components.filter((c) => c.showUptime).map((c) => c.id),
          RANGE_WINDOW_DAYS[range]
        )
      : []
    return {
      label: 'status',
      state: badgeStateOf(status),
      uptimePct: range ? weightedUptime(series, range) : null,
    }
  }

  if (!isTypeId(monitorId, 'status_component')) return UNKNOWN_STATUS_BADGE
  const id = monitorId as StatusComponentId
  const [monitor] = await anonymousComponents(id)
  if (!monitor) return UNKNOWN_STATUS_BADGE

  const uptime =
    range && monitor.showUptime
      ? ((await getUptimeSeries(ANONYMOUS_ACTOR, [id], RANGE_WINDOW_DAYS[range]))[0]?.uptime[
          range
        ] ?? null)
      : null
  return { label: monitor.name, state: badgeStateOf(monitor.status), uptimePct: uptime }
}
