import { hcPathLocale, parseHcIdSlug } from '@/lib/shared/help-center-url'

/** A link in a help article that the widget can open itself. */
export type WidgetHelpLinkTarget =
  | { kind: 'article'; urlId: number; slug: string }
  | { kind: 'collection'; urlId: number; slug: string }

const HC_ITEM_PATH = /^\/hc\/[^/]+\/(articles|collections)\/([^/]+)\/?$/

function hcItemPath(href: string, base: string, origins: ReadonlyArray<string | null | undefined>) {
  try {
    const url = new URL(href, base)
    if (url.origin !== new URL(base).origin && !origins.includes(url.origin)) return null
    const match = HC_ITEM_PATH.exec(url.pathname)
    if (!match || !hcPathLocale(url.pathname)) return null
    return { kind: match[1] as 'articles' | 'collections', idSlug: decodeURIComponent(match[2]) }
  } catch {
    return null
  }
}

/**
 * The help center article or collection a link points to, or null when the
 * widget should leave it to the browser. Matches the public
 * `/hc/{locale}/articles/{urlId}-{slug}` and `/collections/{urlId}-{slug}`
 * paths, relative or on one of `origins` (the page's own origin and the help
 * center's). An article needs its slug: the widget opens articles by slug.
 */
export function widgetHelpLinkTarget(
  href: string,
  base: string,
  origins: ReadonlyArray<string | null | undefined>
): WidgetHelpLinkTarget | null {
  const path = hcItemPath(href, base, origins)
  const idSlug = path && parseHcIdSlug(path.idSlug)
  if (!path || !idSlug) return null
  if (path.kind === 'collections') return { kind: 'collection', ...idSlug }
  return idSlug.slug ? { kind: 'article', ...idSlug } : null
}
