import type { z } from 'zod'
import type { IntegrationId, PostStatusId, TicketStatusId } from '@quackback/ids'
import {
  db,
  eq,
  and,
  inArray,
  isNull,
  integrations,
  postStatuses,
  ticketStatuses,
} from '@/lib/server/db'
import { ConflictError, NotFoundError, ValidationError, DomainException } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'
import { statusMaps } from '../domains/api/status-sync-contract'
import { getIntegrationAuth } from './token-refresh'
import { installationIdentity, installationRevision } from './sync/identity'
import { changeStatusSync } from './management'
import { switchDestinationWebhooks } from './connection-destinations'
import {
  generateWebhookSecret,
  buildWebhookCallbackUrl,
  recordIntegrationLastError,
} from './webhook-registration'

type Maps = z.infer<typeof statusMaps>
type Row = typeof integrations.$inferSelect
const log = logger.child({ component: 'status-sync' })

export async function syncInstallation(id: IntegrationId, provider?: string, revision?: string) {
  const row = await db.query.integrations.findFirst({ where: eq(integrations.id, id) })
  if (!row || (provider && row.integrationType !== provider))
    throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')
  if (revision && installationRevision(row) !== revision)
    throw new ConflictError(
      'INTEGRATION_RECONNECTED',
      'Review the current connection before configuring status sync.'
    )
  const { getIntegration } = await import('./index')
  const definition = getIntegration(row.integrationType)
  if (!definition?.webhookRegistration && !definition?.listExternalStatuses)
    throw new ValidationError('NOT_SUPPORTED', 'This integration has no status synchronization.')
  return { row, definition }
}

export function usableMaps(config: Row['config']) {
  // Do not return unknown fields from a provider's configuration.
  const maps: Maps = {}
  for (const key of Object.keys(statusMaps.shape) as (keyof Maps)[]) {
    const parsed = statusMaps.safeParse({ [key]: config[key] })
    if (parsed.success) Object.assign(maps, parsed.data)
  }
  return {
    statusMappings: maps.statusMappings ?? {},
    ticketStatusMappings: maps.ticketStatusMappings ?? {},
    pushStatusMappings: maps.pushStatusMappings ?? {},
    ticketPushStatusMappings: maps.ticketPushStatusMappings ?? {},
  }
}

export async function changeMappings(id: IntegrationId, input: Maps, revision?: string) {
  const parsed = statusMaps.safeParse(input)
  if (!parsed.success)
    throw new ValidationError(
      'SYNC_INVALID_MAPPING',
      'Check the status names and IDs, then try again.'
    )
  const maps = parsed.data
  const { definition } = await syncInstallation(id, undefined, revision)
  const present = (map: object | undefined) => map && Object.keys(map).length
  if (
    !definition.webhookRegistration &&
    (present(maps.statusMappings) || present(maps.ticketStatusMappings))
  )
    throw new ValidationError(
      'NOT_SUPPORTED',
      'Inbound status sync is unavailable for this integration.'
    )
  if (
    !definition.listExternalStatuses &&
    (present(maps.pushStatusMappings) || present(maps.ticketPushStatusMappings))
  )
    throw new ValidationError(
      'NOT_SUPPORTED',
      'Outbound status review is unavailable for this integration.'
    )
  const unique = (inbound?: Record<string, string | null>, push?: Record<string, string>) => [
    ...new Set([
      ...Object.values(inbound ?? {}).filter((value): value is string => !!value),
      ...Object.keys(push ?? {}),
    ]),
  ]
  const posts = unique(maps.statusMappings, maps.pushStatusMappings) as PostStatusId[]
  const tickets = unique(
    maps.ticketStatusMappings,
    maps.ticketPushStatusMappings
  ) as TicketStatusId[]
  await changeStatusSync(id, revision, async (tx, row) => {
    // Board rules own both legacy post maps. Writing one of their projections
    // would appear to succeed but leave the active per-board rules unchanged.
    if (
      Object.hasOwn(row.config, 'statusRules') &&
      (maps.statusMappings !== undefined || maps.pushStatusMappings !== undefined)
    )
      throw new ConflictError(
        'SYNC_USE_BOARD_RULES',
        'Edit board-specific status rules in the dashboard. Ticket mappings can be updated separately.'
      )
    if (posts.length) {
      const rows = await tx
        .select({ id: postStatuses.id })
        .from(postStatuses)
        .where(and(inArray(postStatuses.id, posts), isNull(postStatuses.deletedAt)))
        .for('share')
      if (rows.length !== posts.length)
        throw new ConflictError(
          'SYNC_INVALID_MAPPING',
          'Use active post statuses from this workspace.'
        )
    }
    if (tickets.length) {
      const rows = await tx
        .select({ id: ticketStatuses.id })
        .from(ticketStatuses)
        .where(and(inArray(ticketStatuses.id, tickets), isNull(ticketStatuses.deletedAt)))
        .for('share')
      if (rows.length !== tickets.length)
        throw new ConflictError(
          'SYNC_INVALID_MAPPING',
          'Use active ticket statuses from this workspace.'
        )
    }
    return { ...row.config, ...maps }
  })
}

function clearRegistration(config: Row['config']) {
  const clean = { ...config }
  for (const key of [
    'statusSyncEnabled',
    'externalWebhookId',
    'webhookSecret',
    'webhookSecretFromProvider',
    'externalWebhookExpiresAt',
    'externalWebhookRetryAt',
    'webhookCallbackUrl',
  ])
    delete clean[key]
  return clean
}

// Refresh outside the transaction, then take the same provider and row
// locks as destination changes. Never call a provider on stale credentials.
export async function switchSync(
  id: IntegrationId,
  enabled: boolean,
  provider?: string,
  expected?: string
) {
  const { row, definition } = await syncInstallation(id, provider, expected)
  const registration = definition.webhookRegistration
  if (!registration)
    throw new ValidationError(
      'NOT_SUPPORTED',
      'Inbound status sync is unavailable for this integration.'
    )
  const type = row.integrationType
  const inboxEnabled =
    type === 'github' &&
    !!(await (
      await import('../domains/channel-accounts/github-connection')
    ).getLiveGitHubConnectionAccount())
  const credentials = registration === 'manual' ? undefined : await getIntegrationAuth(id)
  const callbackUrl = buildWebhookCallbackUrl(type)
  const isManual = registration === 'manual'
  let manualSecret: string | undefined
  let providerFailed = false
  let cleanupRequired = false
  let destinationFailure: string | null = null
  try {
    // Permit only our own refresh of the exact revision reviewed. A concurrent
    // edit before or after it must still fail the check under the row lock.
    const reviewed = expected ?? installationRevision(row)
    const refresh = credentials?.refreshed
    const revision = refresh?.before === reviewed ? refresh.after : reviewed
    await changeStatusSync(id, revision, async (tx, current) => {
      if (credentials?.installation && credentials.installation !== installationIdentity(current))
        throw new ConflictError(
          'INTEGRATION_RECONNECTED',
          'Review the connection before changing status sync.'
        )
      const config = current.config
      const labelRule = config.labelToPost
      const labels =
        (type === 'linear' || type === 'jira') &&
        labelRule !== null &&
        typeof labelRule === 'object' &&
        'enabled' in labelRule &&
        labelRule.enabled === true
      const accessToken = credentials?.accessToken
      // One webhook per destination, each with its own secret stored on it.
      const multiple = definition.destination?.multiple
      if (!enabled) {
        if (inboxEnabled || labels) return { ...config, statusSyncEnabled: false }
        if (multiple) {
          const result = await switchDestinationWebhooks({
            integration: current,
            enabled,
            accessToken: accessToken ?? '',
            inboxEnabled,
            executor: tx,
          })
          cleanupRequired = result.cleanupRequired
          return clearRegistration(config)
        }
        const externalWebhookId = config.externalWebhookId
        if (typeof externalWebhookId === 'string' && registration !== 'manual') {
          if (!accessToken) cleanupRequired = true
          else
            try {
              await registration.unregister({ accessToken, config, externalWebhookId })
            } catch {
              log.warn({ integration_type: type }, 'webhook removal needs provider cleanup')
              cleanupRequired = true
            }
        }
        return clearRegistration(config)
      }
      if (current.status !== 'active')
        throw new ConflictError('INTEGRATION_NOT_ACTIVE', 'Integration must be active')
      if (config.statusSyncEnabled === true)
        throw new ConflictError('SYNC_ALREADY_ENABLED', 'Status sync is already enabled.')
      // Linear and Jira deliver both features through one registration.
      if (labels && config.webhookSecret && config.externalWebhookId)
        return { ...config, statusSyncEnabled: true }
      const secret = generateWebhookSecret()
      const clean = clearRegistration(config)
      if (registration === 'manual') {
        manualSecret = secret
        return { ...clean, webhookSecret: secret, statusSyncEnabled: true }
      }
      if (!accessToken)
        throw new ConflictError(
          'INTEGRATION_RECONNECT_REQUIRED',
          'Reconnect the integration before enabling status sync'
        )
      if (multiple) {
        const { failure } = await switchDestinationWebhooks({
          integration: current,
          enabled,
          accessToken,
          inboxEnabled,
          executor: tx,
        })
        // Keep what did register, and leave the switch off until all of them do.
        destinationFailure = failure
        return failure ? clean : { ...clean, statusSyncEnabled: true }
      }
      try {
        const result = await registration.register({
          accessToken,
          config,
          callbackUrl,
          secret,
          inboxEnabled,
        })
        return {
          ...clean,
          statusSyncEnabled: true,
          webhookSecret: result.webhookSecret || secret,
          webhookCallbackUrl: callbackUrl,
          ...(result.webhookSecret ? { webhookSecretFromProvider: true } : {}),
          ...(result.externalWebhookId ? { externalWebhookId: result.externalWebhookId } : {}),
        }
      } catch (error) {
        providerFailed = true
        const raw = error instanceof Error ? error.message : 'Unknown error'
        if (error instanceof DomainException && error.statusCode < 500) throw error
        if (/not unique|already exists|already registered|duplicate/i.test(raw))
          throw new ConflictError(
            'STATUS_SYNC_WEBHOOK_EXISTS',
            'Remove the existing status sync webhook from the provider before registering it again.',
            error
          )
        throw new Error('Failed to register webhook: ' + raw, { cause: error })
      }
    })
  } catch (error) {
    if (providerFailed) {
      // A provider error can echo a signed URL. Keep diagnostics out of
      // workspace logs and use an installation-independent public message.
      log.error({ integration_type: type }, 'webhook registration failed')
      await recordIntegrationLastError(
        id,
        'Webhook registration failed. Check the provider and destination.'
      ).catch(() => {})
    }
    throw error
  }
  if (destinationFailure) {
    // Each destination also carries its own error, where a repair is offered.
    const message = `Failed to register webhook: ${destinationFailure}`
    log.error({ integration_type: type }, 'destination webhook registration failed')
    await recordIntegrationLastError(id, message).catch(() => {})
    throw new Error(message)
  }
  return { success: true, callbackUrl, isManual, manualSecret, cleanupRequired }
}
