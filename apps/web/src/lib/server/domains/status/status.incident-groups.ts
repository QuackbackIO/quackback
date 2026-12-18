/**
 * A group's shared incident on the admin Incidents screens and the Overview
 * (status.incident-admin.ts): one item, led by its first monitor to go Down,
 * listing every monitor in it. Pure.
 */
import type { StatusComponentId, StatusGroupDraftId, StatusMonitorDowntimeId } from '@quackback/ids'
import type { StatusComponentStatus, StatusDowntimeState } from '@/lib/server/db'
import { deriveTopLevelStatus } from '@/lib/shared/status-calc'

/** One monitor of a group's shared incident. */
export interface DowntimeGroupMonitor {
  downtimeId: StatusMonitorDowntimeId
  componentId: StatusComponentId
  monitorName: string
  publicName: string
  state: StatusDowntimeState
  endedAt: string | null
  rootCause: string | null
  downStatus: StatusComponentStatus
}

/** A group's shared incident: the group's name, and its monitors (filled on Open and the incident page). */
export interface DowntimeGroup {
  draftId: StatusGroupDraftId
  name: string | null
  monitors: DowntimeGroupMonitor[]
}

type Item = { componentId: StatusComponentId; group: DowntimeGroup | null }

/** The monitors a Post of this incident shows Down: the group's still down, or its own. */
export function postsDown(item: Item) {
  if (!item.group) return null
  return item.group.monitors.filter((m) => m.state === 'not_posted' && m.endedAt === null)
}

/** One downtime per group draft: the first of its monitors to go Down. */
export function oneByGroup<T extends { groupDraftId: StatusGroupDraftId | null; startedAt: Date }>(
  rows: T[]
): T[] {
  const lead = new Map<string, T>()
  const out: T[] = []
  for (const row of [...rows].sort((a, b) => a.startedAt.getTime() - b.startedAt.getTime())) {
    if (!row.groupDraftId) out.push(row)
    else if (!lead.has(row.groupDraftId)) {
      lead.set(row.groupDraftId, row)
      out.push(row)
    }
  }
  return out
}

/** The monitors a Post of this incident emails about: the group's still down, or its own. */
export function postedComponentIds(item: Item) {
  const down = postsDown(item)
  return down && down.length > 0 ? down.map((m) => m.componentId) : [item.componentId]
}

/** A group's item with its monitors filled in. */
export function withMonitors<T extends { group: DowntimeGroup | null }>(
  summary: T,
  monitors: Map<string, DowntimeGroupMonitor[]>
): T {
  if (!summary.group) return summary
  return {
    ...summary,
    group: { ...summary.group, monitors: monitors.get(summary.group.draftId) ?? [] },
  }
}

/** A group's worst When down status among the monitors a Post shows Down. */
export function groupDownStatus(summary: Item): StatusComponentStatus | null {
  const down = postsDown(summary)
  return down && down.length > 0 ? deriveTopLevelStatus(down.map((m) => m.downStatus)) : null
}
