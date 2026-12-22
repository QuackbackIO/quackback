import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { db, integrations, integrationEventMappings, eq, and, sql } from '@/lib/server/db'
import type { IntegrationId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { logger } from '@/lib/server/logger'
import { auditableDestination, changedFields } from '@/lib/server/audit/redact'
// cacheDel/CACHE_KEYS are imported dynamically inside handlers to keep the
// database stack out of the client bundle

const log = logger.child({ component: 'integrations' })

// ============================================
// Schemas
// ============================================

const updateIntegrationSchema = z.object({
  id: z.string(),
  enabled: z.boolean().optional(),
  // These settings require a validated rule set or a verified webhook.
  config: z
    .record(z.string(), z.unknown())
    .refine(
      (config) =>
        ![
          'fieldSync',
          'labelToPost',
          'webhookSecret',
          'externalWebhookId',
          'statusRules',
          'statusMappings',
          'pushStatusMappings',
          'statusSyncEnabled',
        ].some((key) => Object.hasOwn(config, key))
    )
    .optional(),
  eventMappings: z
    .array(
      z.object({
        eventType: z.string(),
        enabled: z.boolean(),
      })
    )
    .optional(),
})

const deleteIntegrationSchema = z.object({
  id: z.string(),
})

export type UpdateIntegrationInput = z.infer<typeof updateIntegrationSchema>
export type DeleteIntegrationInput = z.infer<typeof deleteIntegrationSchema>

// ============================================
// Mutations
// ============================================

/**
 * Update integration config and event mappings
 */
export const updateIntegrationFn = createServerFn({ method: 'POST' })
  .validator(updateIntegrationSchema)
  .handler(async ({ data }) => {
    log.debug({ integration_id: data.id }, 'update integration')
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.id as IntegrationId

    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.id, integrationId),
    })

    if (!integration) {
      throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')
    }

    const updates: {
      updatedAt: Date
      status?: 'active' | 'paused'
      config?: ReturnType<typeof sql>
    } = {
      updatedAt: new Date(),
    }

    if (data.enabled !== undefined) {
      updates.status = data.enabled ? 'active' : 'paused'
    }

    if (data.config) {
      // Preserve concurrent changes to other integration settings.
      updates.config = sql`coalesce(${integrations.config},'{}'::jsonb) || ${JSON.stringify(data.config)}::jsonb`
    }

    await db.update(integrations).set(updates).where(eq(integrations.id, integrationId))

    // Batch upsert all event mappings in a single query
    if (data.eventMappings && data.eventMappings.length > 0) {
      await db
        .insert(integrationEventMappings)
        .values(
          data.eventMappings.map((mapping) => ({
            integrationId,
            eventType: mapping.eventType,
            actionType: 'send_message' as const,
            enabled: mapping.enabled,
          }))
        )
        .onConflictDoUpdate({
          target: [
            integrationEventMappings.integrationId,
            integrationEventMappings.eventType,
            integrationEventMappings.actionType,
            integrationEventMappings.targetKey,
          ],
          set: {
            enabled: sql`excluded.enabled`,
            updatedAt: new Date(),
          },
        })
      // A provider serving several destinations repeats its default mappings
      // for each of them, so the same switch covers every repository.
      const { getIntegration } = await import('@/lib/server/integrations')
      if (getIntegration(integration.integrationType)?.destination?.multiple) {
        const { mirrorDestinationEventMappings } =
          await import('@/lib/server/integrations/destination-admin')
        await mirrorDestinationEventMappings(integrationId)
      }
    }

    const { cacheDel, CACHE_KEYS } = await import('@/lib/server/cache')
    await cacheDel(CACHE_KEYS.INTEGRATION_MAPPINGS)
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'integration.updated',
      target: { type: 'integration', id: data.id },
      // Config values can hold tokens and private URLs, so only their keys are kept.
      metadata: {
        integrationType: integration.integrationType,
        changed: changedFields({
          enabled: data.enabled,
          config: data.config,
          eventMappings: data.eventMappings,
        }),
        ...(data.enabled !== undefined ? { enabled: data.enabled } : {}),
        ...(data.config ? { configKeys: Object.keys(data.config).sort() } : {}),
      },
    })
    log.info({ integration_id: data.id }, 'integration updated')
    return { success: true }
  })

/**
 * Delete an integration
 */
export const deleteIntegrationFn = createServerFn({ method: 'POST' })
  .validator(deleteIntegrationSchema)
  .handler(async ({ data }) => {
    log.debug({ integration_id: data.id }, 'delete integration')
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.id as IntegrationId

    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.id, integrationId),
    })

    if (!integration) {
      throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')
    }

    // Resolve platform credentials before acquiring the provider transaction: DB
    // credential reads must not request a second connection from a one-slot pool.
    const { getIntegration } = await import('@/lib/server/integrations')
    const { decryptSecrets } = await import('@/lib/server/integrations/encryption')
    const { getPlatformCredentials } =
      await import('@/lib/server/domains/platform-credentials/platform-credential.service')
    const definition = getIntegration(integration.integrationType)
    const credentials = definition?.onDisconnect
      ? ((await getPlatformCredentials(integration.integrationType)) ?? undefined)
      : undefined
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`integration:${integration.integrationType}`}))`
      )
      const current = await tx.query.integrations.findFirst({
        where: eq(integrations.id, integrationId),
      })
      if (!current) return
      if (
        current.secrets !== integration.secrets ||
        current.connectedAt?.getTime() !== integration.connectedAt?.getTime()
      )
        throw new ConflictError(
          'INTEGRATION_RECONNECTED',
          'Integration was reconnected. Reload before disconnecting.'
        )
      // A provider with a webhook per destination (one per GitHub repository)
      // removes them all here, while the token can still authorize it and
      // before onDisconnect revokes that token. Their rows go with the
      // connection by cascade. Best effort, like onDisconnect.
      if (current.secrets && definition?.destination?.multiple) {
        try {
          const { unregisterDestinationWebhooks } =
            await import('@/lib/server/integrations/connection-destinations')
          const { accessToken } = decryptSecrets<{ accessToken?: string }>(current.secrets)
          await unregisterDestinationWebhooks({
            integration: current,
            accessToken: accessToken ?? '',
            executor: tx,
          })
        } catch (err) {
          log.error(
            { err, integration_type: current.integrationType },
            'destination webhook cleanup failed'
          )
        }
      }
      if (current.secrets && definition?.onDisconnect) {
        try {
          await definition.onDisconnect(
            decryptSecrets(current.secrets),
            (current.config ?? {}) as Record<string, unknown>,
            credentials
          )
        } catch (err) {
          log.error({ err, integration_type: current.integrationType }, 'onDisconnect failed')
        }
      }
      const { unregisterInstall } = await import('@/lib/server/integrations/install-registry')
      await unregisterInstall(
        current.integrationType,
        (current.config ?? {}) as Record<string, unknown>
      )
      await tx.delete(integrations).where(eq(integrations.id, integrationId))
    })

    const { cacheDel, CACHE_KEYS } = await import('@/lib/server/cache')
    await cacheDel(CACHE_KEYS.INTEGRATION_MAPPINGS)
    // A disconnected integration may be the fix for an integrations plan limit.
    const { invalidatePlanLimits } =
      await import('@/lib/server/domains/plan-limits/plan-limits.cache')
    await invalidatePlanLimits()
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'integration.disconnected',
      target: { type: 'integration', id: data.id },
      metadata: { integrationType: integration.integrationType },
    })
    log.info({ integration_id: data.id }, 'integration deleted')
    return { id: data.id }
  })

// ============================================
// Notification Channel CRUD
// ============================================

const addNotificationChannelSchema = z.object({
  integrationId: z.string(),
  channelId: z.string(),
  events: z.array(z.string()),
  boardIds: z.array(z.string()).optional(),
})

const updateNotificationChannelSchema = z.object({
  integrationId: z.string(),
  channelId: z.string(),
  events: z.array(
    z.object({
      eventType: z.string(),
      enabled: z.boolean(),
    })
  ),
  boardIds: z.array(z.string()).nullable().optional(),
})

const removeNotificationChannelSchema = z.object({
  integrationId: z.string(),
  channelId: z.string(),
})

export type AddNotificationChannelInput = z.infer<typeof addNotificationChannelSchema>
export type UpdateNotificationChannelInput = z.infer<typeof updateNotificationChannelSchema>
export type RemoveNotificationChannelInput = z.infer<typeof removeNotificationChannelSchema>

/**
 * Add a notification channel with event mappings
 */
export const addNotificationChannelFn = createServerFn({ method: 'POST' })
  .validator(addNotificationChannelSchema)
  .handler(async ({ data }) => {
    log.debug({ channel_id: data.channelId }, 'add notification channel')
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.integrationId as IntegrationId
    const { validateIntegrationDestination } = await import('@/lib/server/integrations/destination')
    await validateIntegrationDestination(integrationId, { channelId: data.channelId })
    const filters = data.boardIds?.length ? { boardIds: data.boardIds } : null

    await db
      .insert(integrationEventMappings)
      .values(
        data.events.map((eventType) => ({
          integrationId,
          eventType,
          actionType: 'send_message' as const,
          targetKey: data.channelId,
          actionConfig: { channelId: data.channelId },
          filters,
          enabled: true,
        }))
      )
      .onConflictDoUpdate({
        target: [
          integrationEventMappings.integrationId,
          integrationEventMappings.eventType,
          integrationEventMappings.actionType,
          integrationEventMappings.targetKey,
        ],
        set: {
          enabled: sql`excluded.enabled`,
          actionConfig: sql`excluded.action_config`,
          filters: sql`excluded.filters`,
          updatedAt: new Date(),
        },
      })

    const { cacheDel, CACHE_KEYS } = await import('@/lib/server/cache')
    await cacheDel(CACHE_KEYS.INTEGRATION_MAPPINGS)
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'integration.channel.added',
      target: { type: 'integration', id: data.integrationId },
      metadata: {
        destination: auditableDestination(data.channelId),
        events: data.events,
        boardIds: data.boardIds ?? null,
      },
    })
    log.info(
      { channel_id: data.channelId, event_count: data.events.length },
      'notification channel added'
    )
    return { success: true }
  })

/**
 * Update a notification channel's event mappings and board filter
 */
export const updateNotificationChannelFn = createServerFn({ method: 'POST' })
  .validator(updateNotificationChannelSchema)
  .handler(async ({ data }) => {
    log.debug({ channel_id: data.channelId }, 'update notification channel')
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.integrationId as IntegrationId
    const { validateIntegrationDestination } = await import('@/lib/server/integrations/destination')
    await validateIntegrationDestination(integrationId, { channelId: data.channelId })
    const filters = data.boardIds?.length ? { boardIds: data.boardIds } : null

    // Upsert event mappings for this channel
    await db
      .insert(integrationEventMappings)
      .values(
        data.events.map((event) => ({
          integrationId,
          eventType: event.eventType,
          actionType: 'send_message' as const,
          targetKey: data.channelId,
          actionConfig: { channelId: data.channelId },
          filters,
          enabled: event.enabled,
        }))
      )
      .onConflictDoUpdate({
        target: [
          integrationEventMappings.integrationId,
          integrationEventMappings.eventType,
          integrationEventMappings.actionType,
          integrationEventMappings.targetKey,
        ],
        set: {
          enabled: sql`excluded.enabled`,
          filters: sql`excluded.filters`,
          updatedAt: new Date(),
        },
      })

    // Also update filters on any existing mappings for this channel that weren't in the upsert
    await db
      .update(integrationEventMappings)
      .set({ filters, updatedAt: new Date() })
      .where(
        and(
          eq(integrationEventMappings.integrationId, integrationId),
          eq(integrationEventMappings.targetKey, data.channelId)
        )
      )

    const { cacheDel, CACHE_KEYS } = await import('@/lib/server/cache')
    await cacheDel(CACHE_KEYS.INTEGRATION_MAPPINGS)
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'integration.channel.updated',
      target: { type: 'integration', id: data.integrationId },
      metadata: {
        destination: auditableDestination(data.channelId),
        events: data.events,
        boardIds: data.boardIds ?? null,
      },
    })
    log.info({ channel_id: data.channelId }, 'notification channel updated')
    return { success: true }
  })

/**
 * Remove a notification channel and all its event mappings
 */
export const removeNotificationChannelFn = createServerFn({ method: 'POST' })
  .validator(removeNotificationChannelSchema)
  .handler(async ({ data }) => {
    log.debug({ channel_id: data.channelId }, 'remove notification channel')
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.integrationId as IntegrationId

    await db
      .delete(integrationEventMappings)
      .where(
        and(
          eq(integrationEventMappings.integrationId, integrationId),
          eq(integrationEventMappings.targetKey, data.channelId)
        )
      )

    const { cacheDel, CACHE_KEYS } = await import('@/lib/server/cache')
    await cacheDel(CACHE_KEYS.INTEGRATION_MAPPINGS)
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'integration.channel.removed',
      target: { type: 'integration', id: data.integrationId },
      metadata: { destination: auditableDestination(data.channelId) },
    })
    log.info({ channel_id: data.channelId }, 'notification channel removed')
    return { success: true }
  })
