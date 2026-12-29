import { db as defaultDb } from '@/lib/server/db'
import type { Executor } from '@/lib/server/domains/principals/principal.factory'
import { connectorFetch, getValidConnectorAccessToken } from './connector-tokens'
import type { ConnectorRow } from './connectors.service'
import { openConnectorSession, type ConnectorMcpSession } from './mcp-client'

/** Open a session with a connector's MCP server, using whatever it signs in with. */
export async function openRowSession(
  row: ConnectorRow,
  execDb: Executor = defaultDb
): Promise<ConnectorMcpSession> {
  if (row.authMode === 'oauth')
    return openConnectorSession({
      url: row.url,
      auth: { mode: 'oauth' },
      fetch: connectorFetch(row, execDb),
    })
  const bearerToken = (await getValidConnectorAccessToken(row, execDb)) ?? undefined
  return openConnectorSession({ url: row.url, auth: { mode: row.authMode, bearerToken } })
}
