import { createFileRoute } from '@tanstack/react-router'
import { redirectMovedConnector } from '@/lib/shared/moved-route'

/**
 * Retired path: a connector's page is an MCP server's page under Actions. Its
 * OAuth result (`?oauth=`) travels with the visit.
 */
export const Route = createFileRoute('/admin/settings/connectors_/$connectorId')({
  beforeLoad: ({ location, params }) => redirectMovedConnector(params.connectorId, location),
})
