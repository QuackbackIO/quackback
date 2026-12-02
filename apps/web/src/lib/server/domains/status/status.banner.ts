/**
 * The messenger's status banner: what a visitor is told while something is
 * wrong. Pure, over the viewer's own projection of the active incidents and
 * in-progress maintenance (`listActiveStatusIncidents`), so a service hidden
 * from the viewer never raises or reveals anything here.
 */
import type { StatusIncidentId } from '@quackback/ids'
import type { PublicStatusIncident, StatusIncidentImpact, StatusIncidentKind } from './status.types'

export interface StatusBannerItem {
  id: StatusIncidentId
  kind: StatusIncidentKind
  title: string
  impact: StatusIncidentImpact
  /** The newest update's text, or null before the first one. */
  latestUpdate: string | null
  /** When the newest update was posted, or the start when there is none. */
  updatedAt: Date
}

export interface StatusBanner {
  /** The most severe active item. */
  incident: StatusBannerItem
  /** How many other active items there are ("+N more"). */
  moreCount: number
}

/** Banner order: the most severe first. Maintenance ranks below every
 *  incident impact; `none` never shows. */
const BANNER_RANK: Record<StatusIncidentImpact, number> = {
  none: 0,
  maintenance: 1,
  minor: 2,
  major: 3,
  critical: 4,
}

function toBannerItem(incident: PublicStatusIncident): StatusBannerItem {
  let latest: PublicStatusIncident['updates'][number] | null = null
  for (const update of incident.updates) {
    if (!latest || update.createdAt > latest.createdAt) latest = update
  }
  return {
    id: incident.id,
    kind: incident.kind,
    title: incident.title,
    impact: incident.impact,
    latestUpdate: latest?.body ?? null,
    updatedAt: latest?.createdAt ?? incident.startedAt,
  }
}

/**
 * The banner for a viewer's active items, or null when there is nothing to
 * show. Ties in severity go to the item updated last.
 */
export function pickStatusBanner(active: readonly PublicStatusIncident[]): StatusBanner | null {
  const items = active
    .filter((incident) => BANNER_RANK[incident.impact] > 0)
    .map(toBannerItem)
    .sort(
      (a, b) =>
        BANNER_RANK[b.impact] - BANNER_RANK[a.impact] ||
        b.updatedAt.getTime() - a.updatedAt.getTime()
    )
  if (items.length === 0) return null
  return { incident: items[0], moreCount: items.length - 1 }
}
