/** Prepare a browser consent request on the test server. The built app handles the callback. */
import { auth, discoverOAuthServerInfo } from '@modelcontextprotocol/client'
import type { ConnectorId, PrincipalId } from '@quackback/ids'
import { getConnector } from '@/lib/server/domains/assistant/connectors/connectors.service'
import { rememberConsent } from '@/lib/server/domains/assistant/connectors/connector-grant'
import { createConnectorOAuthProvider } from '@/lib/server/domains/assistant/connectors/oauth-provider'
import { OIDC_FAKE_HOSTNAME } from '../support/env'

const row = await getConnector(process.argv[2] as ConnectorId)
if (!row || new URL(row.url).hostname !== OIDC_FAKE_HOSTNAME)
  throw new Error('Expected the local MCP stand-in')
const initiator = { principalId: process.argv[3] as PrincipalId }
const attempt = process.argv[4]
const provider = createConnectorOAuthProvider(row, { stage: 'start', attempt, initiator })
await provider.saveDiscoveryState?.(await discoverOAuthServerInfo(row.url))
await auth(provider, { serverUrl: row.url })
if (!provider.authorizationUrl) throw new Error('No authorization URL')
await rememberConsent(row, initiator, attempt)
process.stdout.write(provider.authorizationUrl.toString())
process.exit(0)
