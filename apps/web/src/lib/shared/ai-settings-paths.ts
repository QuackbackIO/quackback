import { redirect } from '@tanstack/react-router'

/**
 * Where the retired AI settings URLs went. The Agent, Copilot, Skills and
 * Connectors pages became tabs of one Quackback AI module, so an old URL lands
 * on the tab that holds what it showed. The old Agent and Copilot pages chose
 * their section with `?tab=`; that picks the tab now and is dropped, and the
 * rest of the query (an OAuth result) travels with the visit.
 *
 * The settings catch-all loads this when a visit misses every route, so it
 * stays out of the route tree every page loads.
 */

export type LegacyAiPage = 'agent' | 'copilot' | 'skills' | 'connectors'

const AI = '/admin/settings/ai/'

const LEGACY_PAGES = new Set<string>(['agent', 'copilot', 'skills', 'connectors'])

/** The old pages' tabs that are tabs of their own now; Basics became Setup. */
const MOVED_TABS = new Set(['knowledge', 'guidance', 'actions'])

/** The new URL, with its query string, for a visit to a retired AI settings page. */
export function legacyAiSettingsHref(page: LegacyAiPage, searchStr = ''): string {
  const params = new URLSearchParams(searchStr)
  let tab = page === 'skills' ? 'skills' : page === 'connectors' ? 'actions' : 'setup'
  if (page === 'agent' || page === 'copilot') {
    const asked = params.get('tab')
    if (asked !== null && MOVED_TABS.has(asked)) tab = asked
    params.delete('tab')
  }
  const rest = params.toString()
  return `${AI}${tab}${rest ? `?${rest}` : ''}`
}

/** The new URL of a connector's page, now an MCP server under Actions. */
export function legacyConnectorHref(connectorId: string, searchStr = ''): string {
  return `${AI}actions/${encodeURIComponent(connectorId)}${searchStr}`
}

/**
 * Send a visit to a retired AI settings page, named by its path under
 * /admin/settings (`agent`, `connectors/<id>`), or to the module's own URL
 * (`ai`), to where it lives now. Any other path is left alone.
 */
export function redirectRetiredAiPage(path: string, location: { searchStr?: string }): void {
  // The module's own URL: every tab opens to either AI permission, so Setup,
  // the first tab, is the first one any viewer can open. An old `?tab=` link
  // (this URL once led to the Agent page) opens that tab.
  if (path === 'ai') {
    throw redirect({ href: legacyAiSettingsHref('agent', location.searchStr), replace: true })
  }
  const [page = '', connectorId, ...rest] = path.split('/')
  if (!LEGACY_PAGES.has(page) || rest.length > 0) return
  let href: string | null = null
  if (connectorId === undefined)
    href = legacyAiSettingsHref(page as LegacyAiPage, location.searchStr)
  else if (page === 'connectors' && connectorId)
    href = legacyConnectorHref(connectorId, location.searchStr)
  if (href) throw redirect({ href, replace: true })
}
