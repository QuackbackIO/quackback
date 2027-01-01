import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { assertPermission, requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { logger } from '@/lib/server/logger'
import { auditableDestination, changedFields } from '@/lib/server/audit/redact'

const log = logger.child({ component: 'integrations' })

// ============================================
// Schemas
// ============================================

const updateIntegrationSchema = z.object({
  id: z.string(),
  enabled: z.boolean().optional(),
  // Credential, webhook and status fields are only written by their
  // dedicated handlers. A dashboard edit may select a destination.
  config: z
    .strictObject({
      channelId: z
        .string()
        .max(512)
        .regex(/^[^\x00-\x1f\x7f?#\\]*$/)
        .refine((id) => !id.includes('://'))
        .optional(),
      teamId: z.string().max(256).optional(),
      spaceId: z.string().max(256).optional(),
      boardId: z.string().max(256).optional(),
      onDeleteAction: z.enum(['archive', 'nothing']).optional(),
    })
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

    const { updateInstallation } = await import('@/lib/server/integrations/management')
    const integration = await updateInstallation(data, undefined, auth.permissions, (permission) =>
      assertPermission(auth, permission)
    )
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

    const { disconnectInstallation } = await import('@/lib/server/integrations/management')
    const integration = await disconnectInstallation(data)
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

    const { addChannel } = await import('@/lib/server/integrations/management')
    await addChannel(data, undefined, auth.permissions)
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

    const { changeChannel } = await import('@/lib/server/integrations/management')
    await changeChannel(data, undefined, auth.permissions)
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

    const { removeChannel } = await import('@/lib/server/integrations/management')
    await removeChannel(data)
    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'integration.channel.removed',
      target: { type: 'integration', id: data.integrationId },
      metadata: { destination: auditableDestination(data.channelId) },
    })
    log.info({ channel_id: data.channelId }, 'notification channel removed')
    return { success: true }
  })
