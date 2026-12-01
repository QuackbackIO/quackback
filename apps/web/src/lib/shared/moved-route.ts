import { redirect } from '@tanstack/react-router'
import { legacyAiSettingsHref, legacyConnectorHref, type LegacyAiPage } from './ai-settings-paths'

/**
 * Send a visitor of a retired admin URL to the page that took its place. The
 * query string travels with the visit, so a bookmark such as `?tab=guidance`
 * or an OAuth return keeps its meaning.
 */
export function redirectMoved(to: string, location: { searchStr?: string }): never {
  throw redirect({ href: `${to}${location.searchStr ?? ''}`, replace: true })
}

/**
 * Send a visitor of a retired AI settings page (Agent, Copilot, Skills,
 * Connectors) to the Quackback AI tab that holds it.
 */
export function redirectMovedAi(page: LegacyAiPage, location: { searchStr?: string }): never {
  throw redirect({ href: legacyAiSettingsHref(page, location.searchStr), replace: true })
}

/** Send a visitor of a retired connector page to its MCP server page under Actions. */
export function redirectMovedConnector(
  connectorId: string,
  location: { searchStr?: string }
): never {
  throw redirect({ href: legacyConnectorHref(connectorId, location.searchStr), replace: true })
}
