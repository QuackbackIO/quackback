import type { Actor } from '@/lib/server/policy/types'
import { toIsoString, toIsoStringOrNull } from '@/lib/shared/utils'
import { getStatusSettings } from '@/lib/server/domains/settings/settings.status'
import {
  listStatusComponentGroupsWithComponents,
  listUngroupedStatusComponents,
  getOverviewMonitors,
  getUptimeSeries,
  getVisitorTopLevelStatus,
  listStatusIncidents,
  type StatusIncidentWithDetails,
} from '@/lib/server/domains/status'

const UPTIME_DAYS = 30
export function serializeIncident(incident: StatusIncidentWithDetails) {
  return {
    ...incident,
    scheduledStartAt: toIsoStringOrNull(incident.scheduledStartAt),
    scheduledEndAt: toIsoStringOrNull(incident.scheduledEndAt),
    startedAt: toIsoString(incident.startedAt),
    resolvedAt: toIsoStringOrNull(incident.resolvedAt),
    notifiedAt: toIsoStringOrNull(incident.notifiedAt),
    createdAt: toIsoString(incident.createdAt),
    updatedAt: toIsoString(incident.updatedAt),
    updates: incident.updates.map((u) => ({
      ...u,
      notifiedAt: toIsoStringOrNull(u.notifiedAt),
      createdAt: toIsoString(u.createdAt),
    })),
  }
}

export async function statusDashboard(actor: Actor) {
  const [groups, ungrouped, incidents, runningMaintenance, scheduledMaintenance, recent, settings] =
    await Promise.all([
      listStatusComponentGroupsWithComponents(),
      listUngroupedStatusComponents(),
      listStatusIncidents({ kind: 'incident', state: 'active', limit: 20 }),
      listStatusIncidents({
        kind: 'maintenance',
        state: 'active',
        statuses: ['in_progress', 'verifying'],
        limit: 20,
      }),
      listStatusIncidents({
        kind: 'maintenance',
        state: 'active',
        statuses: ['scheduled'],
        order: 'soonest',
        limit: 20,
      }),
      listStatusIncidents({ kind: 'incident', state: 'resolved', limit: 3 }),
      getStatusSettings(),
    ])
  const allComponents = [...ungrouped, ...groups.flatMap((g) => g.components)]

  // Uptime via a policy actor for the authed admin (team actors bypass
  // segment gates, so this sees every component).
  const [{ monitors, decisions }, uptime, topLevelStatus] = await Promise.all([
    getOverviewMonitors(allComponents),
    allComponents.length > 0
      ? getUptimeSeries(
          actor,
          allComponents.map((c) => c.id),
          UPTIME_DAYS,
          { admin: true }
        )
      : Promise.resolve([]),
    // What an anonymous visitor sees: gated services and those the plan
    // hides don't count.
    getVisitorTopLevelStatus(),
  ])

  // Each day's uptime is the mean over every service measured that day,
  // oldest day first.
  const byDay = new Map<string, number[]>()
  for (const day of uptime.flatMap((s) => s.days)) {
    if (day.uptimePct === null) continue
    byDay.set(day.date, [...(byDay.get(day.date) ?? []), day.uptimePct])
  }
  const uptimeDays = [...byDay.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, pcts]) => ({ date, uptimePct: pcts.reduce((a, b) => a + b, 0) / pcts.length }))
  const uptime30d =
    uptimeDays.length > 0
      ? uptimeDays.reduce((sum, d) => sum + d.uptimePct, 0) / uptimeDays.length
      : null

  return {
    enabled: settings.enabled,
    topLevelStatus,
    monitors,
    decisions,
    activeIncidents: incidents.items.map(serializeIncident),
    liveMaintenance: runningMaintenance.items.map(serializeIncident),
    upcomingMaintenance: scheduledMaintenance.items.map(serializeIncident),
    recentIncidents: recent.items.map((i) => ({
      id: i.id,
      title: i.title,
      startedAt: toIsoString(i.startedAt),
      resolvedAt: toIsoStringOrNull(i.resolvedAt),
    })),
    uptime30d,
    uptimeDays,
  }
}
