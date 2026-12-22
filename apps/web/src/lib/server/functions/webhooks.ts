/**
 * Server functions for webhook admin operations
 *
 * Uses shared service layer for business logic.
 */

import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { WEBHOOK_EVENTS } from '@/lib/server/events/integrations/webhook/constants'
import type { WebhookId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { changedFields, urlHost } from '@/lib/server/audit/redact'

const log = logger.child({ component: 'webhooks' })

// ============================================
// Schemas
// ============================================

const createWebhookSchema = z.object({
  url: z.string().url('Invalid URL format'),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'At least one event is required'),
  boardIds: z.array(z.string()).optional(),
})

const updateWebhookSchema = z.object({
  webhookId: z.string(),
  url: z.string().url('Invalid URL format').optional(),
  events: z.array(z.enum(WEBHOOK_EVENTS)).min(1, 'At least one event is required').optional(),
  boardIds: z.array(z.string()).nullable().optional(),
  status: z.enum(['active', 'disabled']).optional(),
})

const deleteWebhookSchema = z.object({
  webhookId: z.string(),
})

const rotateWebhookSecretSchema = z.object({
  webhookId: z.string(),
})

/**
 * A webhook as an audit row shows it. The destination is named by host only:
 * its path and query can carry a token. The signing secret is never included.
 */
function webhookAuditView(webhook: {
  url: string
  events: string[]
  boardIds: string[] | null
  status: string
}) {
  return {
    urlHost: urlHost(webhook.url),
    events: webhook.events,
    boardIds: webhook.boardIds,
    status: webhook.status,
  }
}

// ============================================
// Type Exports
// ============================================

export type CreateWebhookInput = z.infer<typeof createWebhookSchema>
export type UpdateWebhookInput = z.infer<typeof updateWebhookSchema>
export type DeleteWebhookInput = z.infer<typeof deleteWebhookSchema>
export type RotateWebhookSecretInput = z.infer<typeof rotateWebhookSecretSchema>

// ============================================
// Read Operations
// ============================================

/**
 * List all webhooks for the workspace
 */
export const fetchWebhooks = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug({}, 'fetch webhooks')
  await requireAuth({ permission: PERMISSIONS.WEBHOOK_VIEW })

  const { listWebhooks } = await import('@/lib/server/domains/webhooks/webhook.service')
  const webhooks = await listWebhooks()

  log.debug({ count: webhooks.length }, 'fetch webhooks')
  return webhooks
})

// ============================================
// Write Operations
// ============================================

/**
 * Create a new webhook
 * Returns the webhook with secret (only shown once)
 */
export const createWebhookFn = createServerFn({ method: 'POST' })
  .validator(createWebhookSchema)
  .handler(async ({ data }) => {
    log.debug({ url: data.url }, 'create webhook')
    const auth = await requireAuth({ permission: PERMISSIONS.WEBHOOK_MANAGE })

    const { assertCanSubscribeToEvents } =
      await import('@/lib/server/domains/webhooks/webhook-event-access')
    assertCanSubscribeToEvents(data.events, { scopes: null, permissions: auth.permissions })

    const { createWebhook } = await import('@/lib/server/domains/webhooks/webhook.service')
    const result = await createWebhook(
      {
        url: data.url,
        events: data.events,
        boardIds: data.boardIds,
      },
      auth.principal.id
    )

    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'webhook.created',
      target: { type: 'webhook', id: result.webhook.id },
      after: webhookAuditView(result.webhook),
    })

    log.info({ webhook_id: result.webhook.id }, 'webhook created')
    return result
  })

/**
 * Update a webhook
 */
export const updateWebhookFn = createServerFn({ method: 'POST' })
  .validator(updateWebhookSchema)
  .handler(async ({ data }) => {
    log.debug({ webhook_id: data.webhookId }, 'update webhook')
    const auth = await requireAuth({ permission: PERMISSIONS.WEBHOOK_MANAGE })

    const { assertCanUpdateWebhookEvents } =
      await import('@/lib/server/domains/webhooks/webhook-event-access')
    const checked = await assertCanUpdateWebhookEvents(
      data.webhookId as WebhookId,
      { url: data.url, events: data.events },
      { scopes: null, permissions: auth.permissions }
    )

    const { updateWebhook } = await import('@/lib/server/domains/webhooks/webhook.service')
    const webhook = await updateWebhook(
      data.webhookId as WebhookId,
      {
        url: data.url,
        events: data.events,
        boardIds: data.boardIds,
        status: data.status,
      },
      checked
    )

    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'webhook.updated',
      target: { type: 'webhook', id: webhook.id },
      after: webhookAuditView(webhook),
      metadata: {
        changed: changedFields({
          url: data.url,
          events: data.events,
          boardIds: data.boardIds,
          status: data.status,
        }),
      },
    })

    log.info({ webhook_id: webhook.id }, 'webhook updated')
    return webhook
  })

/**
 * Delete a webhook
 */
export const deleteWebhookFn = createServerFn({ method: 'POST' })
  .validator(deleteWebhookSchema)
  .handler(async ({ data }) => {
    log.debug({ webhook_id: data.webhookId }, 'delete webhook')
    const auth = await requireAuth({ permission: PERMISSIONS.WEBHOOK_MANAGE })

    const { deleteWebhook, getWebhookById } =
      await import('@/lib/server/domains/webhooks/webhook.service')
    const removed = await getWebhookById(data.webhookId as WebhookId)
    await deleteWebhook(data.webhookId as WebhookId)

    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'webhook.deleted',
      target: { type: 'webhook', id: data.webhookId },
      before: webhookAuditView(removed),
    })

    log.info({ webhook_id: data.webhookId }, 'webhook deleted')
    return { id: data.webhookId as WebhookId }
  })

/**
 * Rotate a webhook's signing secret
 * Returns the new secret (only shown once)
 */
export const rotateWebhookSecretFn = createServerFn({ method: 'POST' })
  .validator(rotateWebhookSecretSchema)
  .handler(async ({ data }) => {
    log.debug({ webhook_id: data.webhookId }, 'rotate webhook secret')
    const auth = await requireAuth({ permission: PERMISSIONS.WEBHOOK_MANAGE })

    const { rotateWebhookSecret } = await import('@/lib/server/domains/webhooks/webhook.service')
    const result = await rotateWebhookSecret(data.webhookId as WebhookId)

    const { recordAdminChange } = await import('@/lib/server/audit/admin-change')
    await recordAdminChange(auth, {
      event: 'webhook.secret_rotated',
      target: { type: 'webhook', id: data.webhookId },
    })

    log.info({ webhook_id: data.webhookId }, 'webhook secret rotated')
    return result
  })
