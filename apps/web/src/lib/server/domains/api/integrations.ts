import type { z } from 'zod'
import { isValidTypeId, type IntegrationId, type BoardId } from '@quackback/ids'
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from '@/lib/shared/errors'
import { getBaseUrl } from '@/lib/server/config'
import { signOAuthState } from '@/lib/server/auth/oauth-state'
import { db, eq, integrations, boards, inArray, and, isNull } from '@/lib/server/db'
import { getIntegration, getIntegrationCatalog } from '@/lib/server/integrations'
import { beginIntegrationApproval } from '@/lib/server/integrations/oauth-grant'
import { STATE_EXPIRY_MS } from '@/lib/server/integrations/oauth'
import { directorySummary } from '@/lib/server/integrations/directory'
import {
  availableDestinations,
  destinationKinds,
  ensureDestination,
  isRouted,
  selectDestination,
} from '@/lib/server/integrations/destinations'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { movesGitHubInbox } from '@/lib/server/integrations/destination-webhook'
import { assertMayResumeSync } from '@/lib/server/integrations/sync-permissions'
import { permissionsWithinScopes, scopeForPermission } from '@/lib/shared/api-key-scopes'
import { installationRevision } from '@/lib/server/integrations/sync/identity'
import * as manage from '@/lib/server/integrations/management'
import { recordAuditEvent } from '@/lib/server/audit/log'
import { assertCanSubscribeToEvents } from '../webhooks/webhook-event-access'
import { assertTierFeature } from '../settings/tier-enforce'
import { keyInitiator } from '../api-keys/continued-authority'
import { parseTypeId } from './validation'
import { apiWorkspaceId } from './identity'
import { apiKeyAuditActor, assertApiPermissions, type ApiAuthContext } from './auth'
import { validatedQuery } from './query'
import {
  deliveryEvents,
  destinationSearch,
  type integrationChange,
  type integrationStart,
  type destinationSelection,
  type connection,
  type channelSettings,
  type channelRemoval,
} from './integrations-contract'

type Installation = typeof integrations.$inferSelect
function identifiers(provider: string) {
  const definition = getIntegration(provider)
  const supported = deliveryEvents.filter((event) => {
    if (event.startsWith('status.')) return ['teams', 'ntfy', 'slack', 'discord'].includes(provider)
    if (event === 'changelog.published') return provider === 'slack'
    if (event === 'message.created' || event === 'conversation.created') return isRouted(provider)
    if (isRouted(provider) || ['teams', 'ntfy', 'n8n', 'zapier', 'make'].includes(provider))
      return true
    return !!definition?.hook && event === 'post.created'
  })
  return {
    destinations: destinationKinds(provider),
    channelRouting: isRouted(provider),
    events: supported,
    issueSearch: !!definition?.externalLinks?.search,
    issueStatuses: !!definition?.listExternalStatuses,
  }
}

export async function providerCatalog() {
  return (await getIntegrationCatalog()).map(
    ({ id, name, description, category, capabilities, available, managed }) => {
      const def = getIntegration(id)
      return {
        provider: id,
        name,
        description,
        category,
        available,
        managed: !!managed,
        capabilities: capabilities?.map((item) => item.label) ?? [],
        oauth: !!def?.oauth,
        ...identifiers(id),
      }
    }
  )
}

function basic(row: Installation) {
  return {
    id: row.id,
    provider: row.integrationType,
    status: row.status,
    connectedAt: row.connectedAt?.toISOString() ?? null,
  }
}
export async function listIntegrations() {
  return (
    await db.query.integrations.findMany({ orderBy: (row, { asc }) => asc(row.integrationType) })
  ).map(basic)
}
async function current(raw: string, revision?: string) {
  const id = parseTypeId<IntegrationId>(raw, 'integration')
  const row = await db.query.integrations.findFirst({
    where: eq(integrations.id, id),
    with: { eventMappings: true },
  })
  if (!row) throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found.')
  if (revision && installationRevision(row) !== revision)
    throw new ConflictError('INTEGRATION_RECONNECTED', 'This connection changed. Review it again.')
  return row
}
type Connection = Awaited<ReturnType<typeof current>>
function details(row: Connection) {
  // Never expose the provider configuration, callback URLs, stored secrets,
  // diagnostic text or a channel key that may be a webhook URL.
  const provider = row.integrationType
  const options = identifiers(provider)
  return {
    ...basic(row),
    revision: installationRevision(row),
    ...options,
    summary: directorySummary(row),
    lastErrorAt: row.lastErrorAt?.toISOString() ?? null,
    onDeleteAction: row.config.onDeleteAction === 'archive' ? 'archive' : 'nothing',
    mappings: row.eventMappings.flatMap((m) => {
      if (!options.events.some((e) => e === m.eventType) || m.actionType !== 'send_message')
        return []
      const channelId =
        isRouted(provider) &&
        /^[a-zA-Z0-9_-]{1,100}$/.test(m.targetKey) &&
        m.targetKey !== 'default'
          ? m.targetKey
          : null
      return [
        {
          channelId,
          eventType: m.eventType,
          enabled: m.enabled,
          boardIds: m.filters?.boardIds?.filter((b) => isValidTypeId(b, 'board')) ?? [],
        },
      ]
    }),
  }
}
export async function getInstallation(raw: string) {
  return details(await current(raw))
}

export async function destinations(raw: string, url: URL) {
  return availableDestinations(await current(raw), validatedQuery(url, destinationSearch))
}

// The locked write rechecks the live destination using the caller's scoped grants.
function scopedGrants(auth: ApiAuthContext) {
  return [...permissionsWithinScopes(auth.permissions, new Set(auth.apiKey.scopes ?? []))]
}

export function checkSync(auth: ApiAuthContext, config: Installation['config']) {
  try {
    assertMayResumeSync(config, scopedGrants(auth))
  } catch (error) {
    if (error instanceof ForbiddenError && error.requiredPermission) {
      const permission = error.requiredPermission
      if (auth.permissions.has(permission))
        error.requiring({ permission, scope: scopeForPermission(permission) })
    }
    throw error
  }
}
export function checkEvents(auth: ApiAuthContext, events: string[]) {
  assertCanSubscribeToEvents(events, { permissions: auth.permissions, scopes: auth.apiKey.scopes })
}
export const active = (row: Connection) =>
  row.eventMappings.filter((m) => m.enabled).map((m) => m.eventType)
function allowEvents(
  auth: ApiAuthContext,
  row: Connection,
  events: z.infer<typeof channelSettings>['events']
) {
  const supported = identifiers(row.integrationType).events
  if (events.some((event) => !supported.includes(event.eventType)))
    throw new ValidationError('VALIDATION_ERROR', 'Choose an event supported by this provider.')
  checkEvents(
    auth,
    events.filter((event) => event.enabled).map((event) => event.eventType)
  )
}

export async function authorizeProvider(
  auth: ApiAuthContext,
  { provider, subdomain }: z.infer<typeof integrationStart>
) {
  const who = keyInitiator(auth.apiKey)
  const definition = getIntegration(provider)
  if (!definition?.oauth)
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Choose an OAuth provider from the integration catalog.'
    )
  await assertTierFeature('integrations', 'Integrations')
  if (!(await getIntegrationCatalog()).some((row) => row.id === provider && row.available))
    throw new ValidationError(
      'VALIDATION_ERROR',
      'Configure platform credentials before connecting this provider.'
    )
  const currentInstall = await db.query.integrations.findFirst({
    where: eq(integrations.integrationType, provider),
    with: { eventMappings: true },
  })
  if (currentInstall) {
    checkEvents(auth, active(currentInstall))
    checkSync(auth, currentInstall.config)
  }
  const url = new URL('/oauth/' + provider + '/connect', getBaseUrl())
  const nonce = await beginIntegrationApproval(who, provider)
  const state = signOAuthState({
    type: definition.oauth.stateType,
    workspaceId: await apiWorkspaceId(),
    nonce,
    ts: Date.now(),
    returnDomain: url.host,
    principalId: who.principalId,
    delegated: true,
    ...(subdomain ? { preAuthFields: { subdomain } } : {}),
  })
  url.searchParams.set('state', state)
  return { provider, authorizationUrl: url.href, expiresInSeconds: STATE_EXPIRY_MS / 1000 }
}

async function audit(
  auth: ApiAuthContext,
  headers: Headers,
  row: Installation,
  event:
    | 'integration.updated'
    | 'integration.channel.updated'
    | 'integration.channel.removed'
    | 'integration.disconnected',
  changed: string[]
) {
  await recordAuditEvent({
    event,
    actor: apiKeyAuditActor(auth),
    headers,
    target: { type: 'integration', id: row.id },
    metadata: { integrationType: row.integrationType, changed },
  })
}

export async function updateInstallation(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof integrationChange>,
  headers: Headers
) {
  const row = await current(id, input.revision)
  if (input.enabled) {
    await assertTierFeature('integrations', 'Integrations')
    checkEvents(auth, active(row))
    checkSync(auth, row.config)
  }
  if (input.events) {
    if (isRouted(row.integrationType))
      throw new ValidationError('VALIDATION_ERROR', 'Set each notification channel separately.')
    allowEvents(auth, row, input.events)
  }
  if (input.onDeleteAction && !getIntegration(row.integrationType)?.linkedItems)
    throw new ValidationError(
      'VALIDATION_ERROR',
      'This provider does not support linked item archiving.'
    )
  await manage.updateInstallation(
    {
      id,
      enabled: input.enabled,
      eventMappings: input.events,
      ...(input.onDeleteAction ? { config: { onDeleteAction: input.onDeleteAction } } : {}),
    },
    input.revision,
    scopedGrants(auth)
  )
  await audit(
    auth,
    headers,
    row,
    'integration.updated',
    Object.keys(input).filter((k) => k !== 'revision')
  )
  return getInstallation(id)
}

export async function setDestination(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof destinationSelection>,
  headers: Headers
) {
  const row = await current(id, input.revision)
  checkEvents(auth, active(row))
  checkSync(auth, row.config)
  if (await movesGitHubInbox(row, input.destinationId))
    assertApiPermissions(auth, [PERMISSIONS.CHANNEL_ACCOUNT_MANAGE])
  const config = await selectDestination(row, input)
  await manage.updateInstallation({ id, config }, input.revision, scopedGrants(auth))
  await audit(auth, headers, row, 'integration.updated', ['destination'])
  return getInstallation(id)
}

function routed(row: Installation) {
  if (!isRouted(row.integrationType))
    throw new ValidationError('VALIDATION_ERROR', 'Choose an integration with channel routing.')
}
export async function setChannel(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof channelSettings>,
  headers: Headers
) {
  const row = await current(id, input.revision)
  routed(row)
  const { boardIds, channelId, events, revision } = input
  allowEvents(auth, row, events)
  // An updated filter also applies to existing events omitted by the caller.
  checkEvents(
    auth,
    row.eventMappings
      .filter(
        (m) =>
          m.targetKey === channelId && m.enabled && !events.some((e) => e.eventType === m.eventType)
      )
      .map((m) => m.eventType)
  )
  if (boardIds.length) {
    const selected = await db
      .select({ id: boards.id })
      .from(boards)
      .where(and(inArray(boards.id, boardIds as BoardId[]), isNull(boards.deletedAt)))
    if (selected.length !== boardIds.length)
      throw new ValidationError(
        'VALIDATION_ERROR',
        'Supply a unique list of active workspace boards.'
      )
  }
  await ensureDestination(row, { kind: 'channel', destinationId: channelId })
  await manage.changeChannel(
    { integrationId: id, channelId, events, boardIds },
    revision,
    scopedGrants(auth)
  )
  await audit(auth, headers, row, 'integration.channel.updated', ['events', 'boardIds'])
  return getInstallation(id)
}
export async function removeChannel(
  auth: ApiAuthContext,
  id: string,
  { revision, channelId }: z.infer<typeof channelRemoval>,
  headers: Headers
) {
  const row = await current(id, revision)
  routed(row)
  await manage.removeChannel({ integrationId: id, channelId }, revision)
  await audit(auth, headers, row, 'integration.channel.removed', ['channel'])
  return getInstallation(id)
}
export async function disconnect(
  auth: ApiAuthContext,
  id: string,
  { revision }: z.infer<typeof connection>,
  headers: Headers
) {
  const row = await current(id, revision)
  await manage.disconnectInstallation({ id }, revision)
  await audit(auth, headers, row, 'integration.disconnected', ['connection'])
  return { id }
}
