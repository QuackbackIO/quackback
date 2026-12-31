import { widgetHandoffPath } from '@/lib/shared/routing'
import type { PortalSection } from '@/lib/shared/custom-domains'
import { sectionUrl, type SectionOrigins } from '@/lib/shared/section-links'

/**
 * Build the portal URL for "View on feedback board" navigation.
 *
 * Identified visitors go through `/auth/widget-handoff` so the teammate
 * cookie guard runs. Anonymous visitors get the resource URL with no OTT
 * (an anonymous OTT would overwrite an existing portal cookie).
 */

export function buildPortalUrl(params: {
  origin: string
  boardSlug: string
  postId: string
  isIdentified: boolean
  ott: string | null
}): string {
  const { origin, boardSlug, postId, isIdentified, ott } = params
  const dest = `/b/${boardSlug}/posts/${postId}`
  if (isIdentified && ott) {
    return `${origin}${widgetHandoffPath(ott, dest)}`
  }
  return `${origin}${dest}`
}

/** Send an identified visitor through widget-handoff; leave anonymous URLs unchanged. */
export function appendWidgetOtt(url: string, isIdentified: boolean, ott: string | null): string {
  if (!isIdentified || !ott) return url
  const next = new URL(url)
  const returnTo = `${next.pathname}${next.search}`
  return `${next.origin}${widgetHandoffPath(ott, returnTo)}`
}

/**
 * A portal page opened from the widget. An anonymous visitor goes straight to
 * the section's own host when it has one. An identified visitor signs in
 * through widget-handoff on the widget's origin first; it lands on the page
 * there, and the section host middleware carries the session on to the
 * section's host through the section handoff.
 */
export function widgetSectionUrl(params: {
  origin: string
  section: PortalSection
  path: string
  origins: SectionOrigins | null | undefined
  isIdentified: boolean
  ott: string | null
}): string {
  const { origin, section, path, origins, isIdentified, ott } = params
  if (isIdentified && ott) {
    return `${origin}${widgetHandoffPath(ott, path)}`
  }
  return origins ? sectionUrl(section, path, origins) : `${origin}${path}`
}

/** "View on portal" for a changelog entry. */
export function widgetChangelogUrl(params: {
  origin: string
  entryId: string
  origins: SectionOrigins | null | undefined
  isIdentified: boolean
  ott: string | null
}): string {
  const { entryId, ...rest } = params
  return widgetSectionUrl({ ...rest, section: 'changelog', path: `/changelog/${entryId}` })
}
