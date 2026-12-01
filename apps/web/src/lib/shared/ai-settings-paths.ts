/**
 * Where the retired AI settings URLs went. The Agent, Copilot, Skills and
 * Connectors pages became tabs of one Quackback AI module, so an old URL lands
 * on the tab that holds what it showed. The old Agent and Copilot pages chose
 * their section with `?tab=`; that picks the tab now and is dropped, and the
 * rest of the query (an OAuth result) travels with the visit.
 */

export type LegacyAiPage = 'agent' | 'copilot' | 'skills' | 'connectors'

const TAB_TARGETS: Record<string, string> = {
  basics: '/admin/settings/ai/setup',
  knowledge: '/admin/settings/ai/knowledge',
  guidance: '/admin/settings/ai/guidance',
  actions: '/admin/settings/ai/actions',
}

const PAGE_TARGETS: Record<LegacyAiPage, string> = {
  agent: '/admin/settings/ai/setup',
  copilot: '/admin/settings/ai/setup',
  skills: '/admin/settings/ai/skills',
  connectors: '/admin/settings/ai/actions',
}

/** The new URL, with its query string, for a visit to a retired AI settings page. */
export function legacyAiSettingsHref(page: LegacyAiPage, searchStr = ''): string {
  const params = new URLSearchParams(searchStr)
  const tab = params.get('tab')
  let to = PAGE_TARGETS[page]
  if (page === 'agent' || page === 'copilot') {
    if (tab !== null && tab in TAB_TARGETS) to = TAB_TARGETS[tab]!
    params.delete('tab')
  }
  const rest = params.toString()
  return rest ? `${to}?${rest}` : to
}

/** The new URL of a connector's page, now an MCP server under Actions. */
export function legacyConnectorHref(connectorId: string, searchStr = ''): string {
  return `/admin/settings/ai/actions/${encodeURIComponent(connectorId)}${searchStr}`
}
