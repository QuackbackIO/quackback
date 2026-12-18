import { redirect } from '@tanstack/react-router'
import type { TrainingSection } from './ai-training-sections'

/**
 * Where the retired AI settings URLs went. The Agent, Copilot, Skills and
 * Connectors pages became tabs of one Quackback AI module, so an old URL lands
 * on the tab that holds what it showed. The old Agent and Copilot pages chose
 * their section with `?tab=`; that picks the tab now and is dropped, and the
 * rest of the query (an OAuth result) travels with the visit.
 *
 * The Knowledge and Guidance tabs became sections of one Training page, so
 * their URLs (and an old `?tab=knowledge` or `?tab=guidance`) land on that
 * page at the section's anchor. A Knowledge `?view=` picks the section;
 * Snippets are called Q&A now, so `?view=snippets` lands on `#qa`.
 *
 * The settings catch-all loads this when a visit misses every route, so it
 * stays out of the route tree every page loads.
 */

export type LegacyAiPage = 'agent' | 'copilot' | 'skills' | 'connectors'

const AI = '/admin/settings/ai/'

const LEGACY_PAGES = new Set<string>(['agent', 'copilot', 'skills', 'connectors'])

/** The Knowledge tab's `?view=` values, as the Training sections they became. */
const KNOWLEDGE_VIEW_SECTIONS: Record<string, TrainingSection> = {
  documents: 'documents',
  websites: 'websites',
  snippets: 'qa',
}

/** A URL under the module, its query (when any is left) before its hash. */
function aiHref(page: string, params: URLSearchParams, hash?: TrainingSection): string {
  const rest = params.toString()
  return `${AI}${page}${rest ? `?${rest}` : ''}${hash ? `#${hash}` : ''}`
}

/**
 * The Training section a retired Knowledge or Guidance URL lands on: Guidance
 * has its own; Knowledge goes to the library its `?view=` named, else Sources.
 * Takes the `view` out of the query.
 */
function trainingSection(tab: 'knowledge' | 'guidance', params: URLSearchParams): TrainingSection {
  const view = params.get('view')
  params.delete('view')
  if (tab === 'guidance') return 'guidance'
  return (view !== null && KNOWLEDGE_VIEW_SECTIONS[view]) || 'sources'
}

/** The new URL, with its query string, for a visit to a retired AI settings page. */
export function legacyAiSettingsHref(page: LegacyAiPage, searchStr = ''): string {
  const params = new URLSearchParams(searchStr)
  const tab = page === 'agent' || page === 'copilot' ? params.get('tab') : null
  params.delete('tab')
  if (page === 'agent' || page === 'copilot') {
    if (tab === 'knowledge' || tab === 'guidance') {
      return aiHref('training', params, trainingSection(tab, params))
    }
    return aiHref(tab === 'actions' ? 'actions' : 'setup', params)
  }
  return aiHref(page === 'skills' ? 'skills' : 'actions', params)
}

/** The Training URL for a visit to the retired Knowledge or Guidance tab. */
export function retiredTrainingTabHref(tab: 'knowledge' | 'guidance', searchStr = ''): string {
  const params = new URLSearchParams(searchStr)
  return aiHref('training', params, trainingSection(tab, params))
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
  // The Knowledge and Guidance tabs, now sections of Training.
  if (path === 'ai/knowledge' || path === 'ai/guidance') {
    const tab = path === 'ai/knowledge' ? 'knowledge' : 'guidance'
    throw redirect({ href: retiredTrainingTabHref(tab, location.searchStr), replace: true })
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
