import type { z } from 'zod'
import type { ConnectorId } from '@quackback/ids'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { getBaseUrl } from '@/lib/server/config'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { keyInitiator } from '../api-keys/continued-authority'
import * as service from '../assistant/connectors/connectors.service'
import { deleteConnector, refreshConnector } from '../assistant/connectors/connectors.health'
import { connectorGuard } from '../assistant/connectors/connector-access'
import { startConnectorOAuth } from '../assistant/connectors/oauth-provider'
import { type ApiAuthContext, apiKeyAuditActor } from './auth'
import { parseTypeId } from './validation'
import type { connectorAdd, connectorChange, connectorToken } from './ai-connectors-contract'

const connectorId = (id: string) => parseTypeId<ConnectorId>(id, 'connector')
function requireRow(row: service.ConnectorRow | null) {
  if (!row) throw new NotFoundError('NOT_FOUND', 'Connector not found.')
  return row
}

function project(row: service.ConnectorRow) {
  const { url, lastError: _error, ...data } = service.toConnectorDTO(row)
  // Endpoint paths and query strings can be credentials. Upstream error
  // messages can contain headers or links, so only send a status and time.
  return { ...data, origin: new URL(url).origin }
}
function guard(auth: ApiAuthContext) {
  keyInitiator(auth.apiKey)
  return connectorGuard(auth.permissions)
}
export async function listConnectors() {
  return (await service.listConnectors()).map(project)
}
export async function getConnector(id: string) {
  return project(requireRow(await service.getConnector(connectorId(id))))
}

async function audit(
  auth: ApiAuthContext,
  headers: Headers,
  event:
    'assistant.connector.created' | 'assistant.connector.refreshed' | 'assistant.connector.updated',
  row: service.ConnectorRow
) {
  await recordAuditEvent({
    event,
    headers,
    actor: apiKeyAuditActor(auth),
    target: { type: 'connector', id: row.id },
    after: {
      name: row.name,
      enabled: row.enabled,
      authMode: row.authMode,
      assignments: row.assignments,
    },
  })
  return project(row)
}

export async function registerConnector(
  auth: ApiAuthContext,
  input: z.infer<typeof connectorAdd>,
  headers: Headers
) {
  guard(auth)(null, input.assignments)
  try {
    const row = await service.createConnector({ ...input, createdByPrincipalId: auth.principalId })
    return {
      ...(await audit(auth, headers, 'assistant.connector.created', row)),
      authorizationRequired: false,
    }
  } catch (err) {
    // The row is already durable. Leave the browser step explicitly resumable.
    if (!(err instanceof service.ConnectorOAuthRequiredError)) throw err
    return {
      ...(await audit(auth, headers, 'assistant.connector.created', err.row)),
      authorizationRequired: true,
    }
  }
}

type Changes = z.infer<typeof connectorChange>
async function update(
  auth: ApiAuthContext,
  id: string,
  input: Changes | { authMode: 'bearer'; bearerToken: string },
  headers: Headers
) {
  const row = requireRow(await service.updateConnector(connectorId(id), input, guard(auth)))
  return audit(auth, headers, 'assistant.connector.updated', row)
}
export async function changeConnector(
  auth: ApiAuthContext,
  id: string,
  input: Changes,
  headers: Headers
) {
  return update(auth, id, input, headers)
}
export async function setToken(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof connectorToken>,
  headers: Headers
) {
  return update(auth, id, { authMode: 'bearer', bearerToken: input.bearerToken }, headers)
}

export async function refresh(auth: ApiAuthContext, id: string, headers: Headers) {
  const row = requireRow(await refreshConnector(connectorId(id), guard(auth)))
  return audit(auth, headers, 'assistant.connector.refreshed', row)
}

export async function remove(auth: ApiAuthContext, id: string, headers: Headers) {
  if (!(await deleteConnector(connectorId(id), guard(auth))))
    throw new NotFoundError('NOT_FOUND', 'Connector not found.')
  await recordAuditEvent({
    event: 'assistant.connector.deleted',
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'connector', id },
  })
  return { id }
}

export async function startConsent(auth: ApiAuthContext, id: string) {
  const origin = new URL(getBaseUrl())
  const request = new Request(new URL('/oauth/connector/callback', origin), {
    headers: { host: origin.host, 'x-forwarded-proto': origin.protocol.slice(0, -1) },
  })
  const cid = connectorId(id)
  try {
    const result = await startConnectorOAuth(cid, request, keyInitiator(auth.apiKey), guard(auth))
    return { id, authorizationUrl: result.authorizationUrl, expiresInSeconds: 600 }
  } catch (error) {
    if (error instanceof Error && 'statusCode' in error) throw error
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Could not start authorization. Check the connector and try again.'
    )
  }
}
