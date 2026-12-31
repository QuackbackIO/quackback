/**
 * The messenger's status banner: what a visitor is told while something is
 * wrong. Pure, over the viewer's own projection of the active incidents and
 * in-progress maintenance (`listActiveStatusIncidents`), so a service hidden
 * from the viewer never raises or reveals anything here.
 */
import type { StatusIncidentId } from '@quackback/ids'
import type { StatusMessengerBanner } from '@/lib/shared/status-settings'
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

/** Banner order: the most severe first. Maintenance ranks below every
 *  incident impact; `none` never shows. */
const BANNER_RANK: Record<StatusIncidentImpact, number> = {
  none: 0,
  maintenance: 1,
  minor: 2,
  major: 3,
  critical: 4,
}

/** The lowest rank each workspace setting shows; `off` shows nothing. */
const MIN_RANK: Record<StatusMessengerBanner, number> = {
  all: BANNER_RANK.maintenance,
  major_critical: BANNER_RANK.major,
  off: Number.POSITIVE_INFINITY,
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
 * The items the banner may show for a viewer's active list under the
 * workspace's setting, most severe first; ties go to the item updated last.
 * The widget leads with the first one the visitor has not dismissed.
 */
export function rankStatusBannerItems(
  active: readonly PublicStatusIncident[],
  setting: StatusMessengerBanner
): StatusBannerItem[] {
  const minRank = MIN_RANK[setting]
  return active
    .filter((incident) => BANNER_RANK[incident.impact] >= minRank)
    .map(toBannerItem)
    .sort(
      (a, b) =>
        BANNER_RANK[b.impact] - BANNER_RANK[a.impact] ||
        b.updatedAt.getTime() - a.updatedAt.getTime()
    )
}
