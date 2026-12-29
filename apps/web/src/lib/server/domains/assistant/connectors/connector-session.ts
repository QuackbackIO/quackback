import { db as defaultDb } from '@/lib/server/db'
import type { Executor } from '@/lib/server/domains/principals/principal.factory'
import { connectorRequests, requestScopeAtNextSignIn } from './connector-tokens'
import type { ConnectorRow } from './connectors.service'
import { openConnectorSession, type ConnectorMcpSession } from './mcp-client'

/** Open a session with a connector's MCP server, using whatever it signs in with. */
export function openRowSession(
  row: ConnectorRow,
  execDb: Executor = defaultDb
): Promise<ConnectorMcpSession> {
  return openConnectorSession({
    url: row.url,
    ...connectorRequests(row, execDb),
    onInsufficientScope: (scope) => requestScopeAtNextSignIn(row, scope, execDb),
  })
}
