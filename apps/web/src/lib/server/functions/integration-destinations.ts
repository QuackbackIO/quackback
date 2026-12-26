/**
 * Server functions for an integration's routing destinations — the target
 * container a created issue/task/card lands in (Trello lists, Jira projects,
 * GitHub repos, Linear teams, ...). `fetchIntegrationDestinationsFn` lists
 * what the provider offers via its `destinations[kind]` capability
 * (`parentId` scopes a dependent kind, e.g. Trello list within a board). The
 * others read and repair the destinations a connection already serves
 * (`integration_destinations`, for providers with `destination.multiple`).
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { db, integrations, integrationDestinations, eq } from '@/lib/server/db'
import type { IntegrationDestinationId } from '@quackback/ids'
import type { DestinationItem } from '@/lib/server/integrations/types'
import type {
  DestinationCommentVisibility,
  DestinationDirection,
} from '@/lib/server/integrations/connection-destinations'
import type { DestinationTicketIssues } from '@/lib/server/integrations/destination-admin'
import type { IssuePushStateMappings } from '@/lib/shared/issue-push'
import type {
  GitHubInboundMode,
  GitHubTicketScope,
} from '@/lib/server/domains/channel-accounts/github-connection'
import { getRequestHeaders } from '@tanstack/react-start/server'
import { recordAuditEvent, actorFromAuth } from '@/lib/server/audit/log'
import { recordAdminChange } from '@/lib/server/audit/admin-change'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { NotFoundError, ValidationError } from '@/lib/shared/errors'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'integration-destinations' })

// NOTE: the registry is imported DYNAMICALLY inside the handler — a top-level
// import pulls the whole provider graph (db/kv/jobs) into the client
// bundle via the createServerFn stub, which import-protection rejects.

const fetchDestinationsSchema = z.object({
  integrationType: z.string(),
  kind: z.string(),
  parentId: z.string().optional(),
})

const listConnectedDestinationsSchema = z.object({ integrationType: z.string() })

const reconnectDestinationSchema = z.object({ destinationId: z.string() })

const addDestinationSchema = z.object({
  integrationType: z.string().min(1).max(50),
  kind: z.string().min(1).max(32),
  externalId: z.string().trim().min(1).max(200),
})

const destinationIdSchema = z.object({ destinationId: z.string().max(100) })

const setDestinationEnabledSchema = destinationIdSchema.extend({ enabled: z.boolean() })

/** Validated again by the provider's own schema (`destination.multiple.configSchema`). */
const setDestinationConfigSchema = destinationIdSchema.extend({
  config: z.record(z.string(), z.unknown()),
})

/** A destination's ticket opt-in; ids are capped to keep the stored filters small. */
const setDestinationTicketIssuesSchema = destinationIdSchema.extend({
  enabled: z.boolean(),
  teamIds: z.array(z.string().max(100)).max(50),
  ticketTypeIds: z.array(z.string().max(100)).max(50),
})

export type { DestinationItem }

/** One destination a connection serves, as the settings page shows it. Never carries its secret. */
export interface IntegrationDestinationSummary {
  id: string
  kind: string
  externalId: string
  enabled: boolean
  /** Which way it syncs (`both` unless its settings say otherwise). */
  direction: DestinationDirection
  /** GitHub: whether its issues and comments come into the inbox, and whether each opens a ticket. */
  inboundMode: GitHubInboundMode
  /** GitHub: the team and ticket type its tickets get, in `tickets` mode. */
  ticketScope: GitHubTicketScope
  /** GitHub: whether an issue's assignee follows onto its linked tickets. */
  assigneeSync: boolean
  /** Whether a linked ticket's public replies are posted to its issues there as comments. */
  postRepliesAsComments: boolean
  /** What a comment on an issue there becomes on the tickets linked to it. */
  commentVisibility: DestinationCommentVisibility
  /** Whether linked issues there follow their tickets automatically (guarded writes). */
  applyAutomatically: boolean
  /** Ticket status id → the issue it gives, where set; others use the default. */
  pushStatusMappings: IssuePushStateMappings
  /** Whether the tickets it matches (by team and type; none chosen: every ticket) get an issue there. */
  ticketIssues: DestinationTicketIssues
  /** The connection's default destination (`config.channelId`). */
  isDefault: boolean
  webhookRegistered: boolean
  webhookEvents: string[]
  lastError: string | null
  lastErrorAt: string | null
  lastInboundAt: string | null
}

/**
 * Fetch selectable destinations of a given `kind` from a connected
 * integration. Returns `[]` for an unsupported kind or an inactive/missing
 * integration.
 */
export const fetchIntegrationDestinationsFn = createServerFn({ method: 'POST' })
  .validator(fetchDestinationsSchema)
  .handler(async ({ data }): Promise<DestinationItem[]> => {
    log.debug(
      { integration_type: data.integrationType, kind: data.kind, parent_id: data.parentId },
      'fetch integration destinations'
    )
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const { getIntegration } = await import('@/lib/server/integrations')
    const destination = getIntegration(data.integrationType)?.destinations?.[data.kind]
    if (!destination) return []

    // A dependent kind can't be listed until its parent is chosen.
    if (destination.childOf && !data.parentId) return []

    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.integrationType, data.integrationType),
    })
    if (!integration?.secrets || integration.status !== 'active') return []

    // Centralized token refresh (IF WO-13) so slot `list` closures stay thin.
    const { withIntegrationReadAuth } = await import('@/lib/server/integrations/token-refresh')
    return withIntegrationReadAuth(integration.id, async ({ accessToken, config }) =>
      accessToken ? destination.list({ accessToken, config, parentId: data.parentId }) : []
    )
  })

/**
 * The destinations a connection serves, with each one's webhook health.
 * Empty when the integration is not connected.
 */
export const listIntegrationDestinationsFn = createServerFn({ method: 'GET' })
  .validator(listConnectedDestinationsSchema)
  .handler(async ({ data }): Promise<IntegrationDestinationSummary[]> => {
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_VIEW })

    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.integrationType, data.integrationType),
      columns: { id: true, config: true },
    })
    if (!integration) return []

    const { listDestinations, destinationDirection, destinationCommentVisibility } =
      await import('@/lib/server/integrations/connection-destinations')
    const { githubInboundMode, githubTicketScope } =
      await import('@/lib/server/domains/channel-accounts/github-connection')
    const { listDestinationTicketIssues } =
      await import('@/lib/server/integrations/destination-admin')
    const ticketIssues = await listDestinationTicketIssues(integration.id)
    const defaultId = (integration.config as Record<string, unknown>).channelId
    return (await listDestinations(integration.id)).map((destination) => ({
      id: destination.id,
      kind: destination.kind,
      externalId: destination.externalId,
      enabled: destination.enabled,
      direction: destinationDirection(destination),
      inboundMode: githubInboundMode(destination.config),
      ticketScope: githubTicketScope(destination.config),
      assigneeSync: destination.config.assigneeSync === true,
      postRepliesAsComments: destination.config.postRepliesAsComments === true,
      commentVisibility: destinationCommentVisibility(destination),
      applyAutomatically: destination.config.applyAutomatically === true,
      pushStatusMappings: destination.config.pushStatusMappings ?? {},
      ticketIssues: ticketIssues.get(destination.id) ?? {
        enabled: false,
        teamIds: [],
        ticketTypeIds: [],
      },
      isDefault:
        typeof defaultId === 'string' &&
        defaultId.toLowerCase() === destination.externalId.toLowerCase(),
      webhookRegistered: !!destination.externalWebhookId,
      webhookEvents: destination.webhookEvents ?? [],
      lastError: destination.lastError,
      lastErrorAt: destination.lastErrorAt?.toISOString() ?? null,
      lastInboundAt: destination.lastInboundAt?.toISOString() ?? null,
    }))
  })

/**
 * Repair one destination's webhook: register it again (the provider patches
 * a hook it already has at our URL), keeping the destination's secret, and
 * clear its recorded error. A failure is recorded on the destination and
 * returned to the caller.
 */
export const reconnectIntegrationDestinationFn = createServerFn({ method: 'POST' })
  .validator(reconnectDestinationSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    log.debug({ destination_id: data.destinationId }, 'reconnect integration destination')
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const destination = await db.query.integrationDestinations.findFirst({
      where: eq(integrationDestinations.id, data.destinationId as IntegrationDestinationId),
    })
    if (!destination) throw new NotFoundError('DESTINATION_NOT_FOUND', 'Repository not found')
    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.id, destination.integrationId),
    })
    if (integration?.status !== 'active')
      throw new ValidationError('INTEGRATION_UNAVAILABLE', 'Connect the integration first')

    const { getIntegrationAuth } = await import('@/lib/server/integrations/token-refresh')
    const { accessToken } = await getIntegrationAuth(integration.id)
    if (!accessToken)
      throw new ValidationError(
        'INTEGRATION_UNAVAILABLE',
        'Reconnect the integration before repairing its webhook'
      )

    const { registerDestinationWebhook, clearDestinationError, recordDestinationError } =
      await import('@/lib/server/integrations/connection-destinations')
    try {
      await registerDestinationWebhook({ integration, destination, accessToken })
    } catch (error) {
      const raw = error instanceof Error ? error.message : String(error)
      log.error({ err: error, destination_id: destination.id }, 'webhook repair failed')
      await recordDestinationError(destination.id, `Failed to register webhook: ${raw}`).catch(
        () => {}
      )
      throw new Error(`Failed to register webhook: ${raw}`, { cause: error })
    }
    await clearDestinationError(destination.id)
    return { ok: true }
  })

/**
 * Start syncing one more destination (a GitHub repository) on a connection
 * that serves several. Audited.
 */
export const addIntegrationDestinationFn = createServerFn({ method: 'POST' })
  .validator(addDestinationSchema)
  .handler(async ({ data }): Promise<{ id: string; externalId: string }> => {
    log.debug(
      { integration_type: data.integrationType, kind: data.kind },
      'add integration destination'
    )
    const ctx = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { addDestination } = await import('@/lib/server/integrations/destination-admin')
    const destination = await addDestination(data)
    await recordAuditEvent({
      event: 'integration.destination.added',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      target: { type: 'integration_destination', id: destination.id },
      after: {
        integrationType: data.integrationType,
        kind: destination.kind,
        externalId: destination.externalId,
      },
    })
    return { id: destination.id, externalId: destination.externalId }
  })

/**
 * Stop syncing a destination: its webhook, links and mappings go with it.
 * Audited.
 */
export const removeIntegrationDestinationFn = createServerFn({ method: 'POST' })
  .validator(destinationIdSchema)
  .handler(async ({ data }): Promise<{ unlinkedTickets: number; unlinkedPosts: number }> => {
    log.debug({ destination_id: data.destinationId }, 'remove integration destination')
    const ctx = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { removeDestination } = await import('@/lib/server/integrations/destination-admin')
    const { destination, unlinkedTickets, unlinkedPosts } = await removeDestination(
      data.destinationId
    )
    await recordAuditEvent({
      event: 'integration.destination.removed',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      target: { type: 'integration_destination', id: destination.id },
      before: { kind: destination.kind, externalId: destination.externalId },
      metadata: { unlinkedTickets, unlinkedPosts },
    })
    return { unlinkedTickets, unlinkedPosts }
  })

/** Switch a destination on or off; its webhook stays registered either way. */
export const setIntegrationDestinationEnabledFn = createServerFn({ method: 'POST' })
  .validator(setDestinationEnabledSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { setDestinationEnabled } = await import('@/lib/server/integrations/destination-admin')
    const destination = await setDestinationEnabled(data.destinationId, data.enabled)
    await recordAdminChange(ctx, {
      event: 'integration.updated',
      target: { type: 'integration', id: destination.integrationId },
      metadata: {
        destinationId: destination.id,
        externalId: destination.externalId,
        changed: ['enabled'],
        enabled: data.enabled,
      },
    })
    return { ok: true }
  })

/**
 * Patch a destination's provider-specific settings (GitHub: `direction`,
 * `assigneeSync`, `postRepliesAsComments`, `applyAutomatically`, `pushStatusMappings`).
 */
export const setIntegrationDestinationConfigFn = createServerFn({ method: 'POST' })
  .validator(setDestinationConfigSchema)
  .handler(async ({ data }): Promise<{ ok: true }> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { updateDestinationConfig } = await import('@/lib/server/integrations/destination-admin')
    const destination = await updateDestinationConfig(data.destinationId, data.config)
    // Only the keys: a config value is the teammate's choice, never needed to read the row.
    await recordAdminChange(ctx, {
      event: 'integration.updated',
      target: { type: 'integration', id: destination.integrationId },
      metadata: {
        destinationId: destination.id,
        externalId: destination.externalId,
        changed: ['config'],
        configKeys: Object.keys(data.config).sort(),
      },
    })
    return { ok: true }
  })

/**
 * Switch a destination's ticket opt-in on or off, or change which teams and
 * ticket types it covers: a ticket opened from then on that matches gets an
 * issue there.
 */
export const setIntegrationDestinationTicketIssuesFn = createServerFn({ method: 'POST' })
  .validator(setDestinationTicketIssuesSchema)
  .handler(async ({ data }): Promise<DestinationTicketIssues> => {
    const ctx = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { setDestinationTicketIssues } =
      await import('@/lib/server/integrations/destination-admin')
    const { destinationId, ...settings } = data
    const saved = await setDestinationTicketIssues(destinationId, settings)
    const destination = await db.query.integrationDestinations.findFirst({
      where: eq(integrationDestinations.id, destinationId as IntegrationDestinationId),
    })
    await recordAdminChange(ctx, {
      event: 'integration.updated',
      target: { type: 'integration', id: destination?.integrationId ?? null },
      metadata: {
        destinationId,
        externalId: destination?.externalId ?? null,
        changed: ['ticketIssues'],
        ticketIssues: saved.enabled,
        teamIds: saved.teamIds,
        ticketTypeIds: saved.ticketTypeIds,
      },
    })
    return saved
  })
