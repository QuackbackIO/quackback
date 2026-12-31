/**
 * Webhook Service - Business logic for webhook operations
 *
 * Shared by both API routes and admin UI server functions.
 */

import { invalidatePlanLimits } from '@/lib/server/domains/plan-limits/plan-limits.cache'
import crypto from 'crypto'
import { db, webhooks, eq, and, isNull, sql } from '@/lib/server/db'
import { createId, type PrincipalId, type WebhookId } from '@quackback/ids'
import { encryptWebhookSecret } from './encryption'
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  withRefusalValues,
} from '@/lib/shared/errors'
import { cacheDel, CACHE_KEYS } from '@/lib/server/cache'
import { isValidWebhookUrl } from '@/lib/server/events/integrations/webhook/constants'
import { logger } from '@/lib/server/logger'
import type {
  Webhook,
  CreateWebhookInput,
  CreateWebhookResult,
  UpdateWebhookInput,
} from './webhook.types'
export type { Webhook, CreateWebhookInput, CreateWebhookResult, UpdateWebhookInput }

const log = logger.child({ component: 'webhooks' })

/** Maximum webhooks per workspace */
const MAX_WEBHOOKS = 25

/**
 * Generate a webhook signing secret
 */
function generateSecret(): string {
  return `whsec_${crypto.randomBytes(32).toString('base64url')}`
}

/**
 * Create a new webhook
 */
export async function createWebhook(
  input: CreateWebhookInput,
  createdById: PrincipalId
): Promise<CreateWebhookResult> {
  log.debug({ event_count: input.events.length, created_by_id: createdById }, 'create webhook')
  // Two questions, asked in order: does this workspace's plan include webhooks,
  // and has the operator capped the feature. Both refuse with a 402; only the
  // first can name the plan that would grant it. No-op on any install without a
  // plan, which is every self-hosted one — see domains/settings/cloud/entitlements.ts.
  const { requireEntitlement } = await import('@/lib/server/domains/settings/cloud/entitlements')
  await requireEntitlement('webhooks')
  const { assertTierFeature } = await import('@/lib/server/domains/settings/tier-enforce')
  await assertTierFeature('webhooks', 'Webhooks')

  // Validate URL
  if (!input.url?.trim()) {
    throw new ValidationError('VALIDATION_ERROR', 'Webhook URL is required')
  }
  if (!isValidWebhookUrl(input.url)) {
    throw new ValidationError(
      'WEBHOOK_URL_NOT_ALLOWED',
      'Invalid webhook URL: must be HTTPS and cannot target private networks'
    )
  }

  // Validate events
  if (!input.events || input.events.length === 0) {
    throw new ValidationError('VALIDATION_ERROR', 'At least one event is required')
  }

  // Check webhook limit. Deleting a webhook is a soft delete, so only live
  // webhooks count; otherwise deleted ones would use up the limit for good.
  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(webhooks)
    .where(isNull(webhooks.deletedAt))
  if (count >= MAX_WEBHOOKS) {
    throw withRefusalValues(
      new ValidationError(
        'WEBHOOK_LIMIT_REACHED',
        `Maximum of ${MAX_WEBHOOKS} webhooks allowed per workspace`
      ),
      { max: MAX_WEBHOOKS }
    )
  }

  // Generate signing secret
  const secret = generateSecret()
  const webhookId = createId('webhook')

  // Encrypt secret for storage using webhookId as salt
  const secretEncrypted = encryptWebhookSecret(secret)

  // Create webhook
  const [webhook] = await db
    .insert(webhooks)
    .values({
      id: webhookId,
      createdById,
      url: input.url,
      secret: secretEncrypted,
      events: input.events,
      boardIds: input.boardIds ?? null,
    })
    .returning()

  await cacheDel(CACHE_KEYS.ACTIVE_WEBHOOKS)

  return {
    webhook: mapWebhook(webhook),
    secret,
  }
}

/**
 * List all webhooks (excludes soft-deleted)
 */
export async function listWebhooks(): Promise<Webhook[]> {
  const result = await db.query.webhooks.findMany({
    where: isNull(webhooks.deletedAt),
    orderBy: (t, { desc }) => [desc(t.createdAt)],
  })

  return result.map(mapWebhook)
}

/** A webhook that has not been deleted; a deleted one is not found. */
function liveWebhook(id: WebhookId) {
  return and(eq(webhooks.id, id), isNull(webhooks.deletedAt))
}

/**
 * Get a webhook by ID (excludes soft-deleted)
 */
export async function getWebhookById(id: WebhookId): Promise<Webhook> {
  const webhook = await db.query.webhooks.findFirst({
    where: liveWebhook(id),
  })

  if (!webhook) {
    throw new NotFoundError('WEBHOOK_NOT_FOUND', 'Webhook not found')
  }

  return mapWebhook(webhook)
}

/**
 * Update a webhook
 */
export async function updateWebhook(
  id: WebhookId,
  input: UpdateWebhookInput,
  checked?: Pick<Webhook, 'url' | 'events'>
): Promise<Webhook> {
  log.debug({ webhook_id: id }, 'update webhook')
  // Validate URL if provided
  if (input.url !== undefined) {
    if (!input.url?.trim()) {
      throw new ValidationError('VALIDATION_ERROR', 'Webhook URL cannot be empty')
    }
    if (!isValidWebhookUrl(input.url)) {
      throw new ValidationError(
        'WEBHOOK_URL_NOT_ALLOWED',
        'Invalid webhook URL: must be HTTPS and cannot target private networks'
      )
    }
  }

  // Validate events if provided
  if (input.events !== undefined && input.events.length === 0) {
    throw new ValidationError('VALIDATION_ERROR', 'At least one event is required')
  }

  // Build update object
  const updateData: Record<string, unknown> = {
    updatedAt: new Date(),
  }

  if (input.url !== undefined) updateData.url = input.url
  if (input.events !== undefined) updateData.events = input.events
  if (input.boardIds !== undefined) updateData.boardIds = input.boardIds
  if (input.status !== undefined) {
    updateData.status = input.status
    // Turning a disabled webhook back on starts its failure count afresh.
    // Saving an active webhook as active again (any edit from the settings
    // dialog) keeps the count, so a failing endpoint stays visible. Decided on
    // the stored status in the same statement, so no read can go stale.
    if (input.status === 'active') {
      updateData.failureCount = sql`CASE WHEN ${webhooks.status} = 'active' THEN ${webhooks.failureCount} ELSE 0 END`
      updateData.lastError = sql`CASE WHEN ${webhooks.status} = 'active' THEN ${webhooks.lastError} ELSE NULL END`
    }
  }

  // A concurrent change must not combine a destination authorized for one
  // set of events with a different set approved for another destination.
  const [webhook] = await db
    .update(webhooks)
    .set(updateData)
    .where(
      and(
        liveWebhook(id),
        checked ? eq(webhooks.url, checked.url) : undefined,
        checked ? eq(webhooks.events, checked.events) : undefined
      )
    )
    .returning()

  if (!webhook) {
    if (checked) {
      await getWebhookById(id)
      throw new ConflictError(
        'WEBHOOK_CHANGED',
        'The webhook changed. Review its events and destination before trying again.'
      )
    }
    throw new NotFoundError('WEBHOOK_NOT_FOUND', 'Webhook not found')
  }

  await cacheDel(CACHE_KEYS.ACTIVE_WEBHOOKS)
  // An endpoint switched off may be the fix for a webhooks plan limit.
  await invalidatePlanLimits()
  return mapWebhook(webhook)
}

/**
 * Soft delete a webhook
 *
 * Sets deletedAt timestamp instead of removing the row.
 */
export async function deleteWebhook(id: WebhookId): Promise<void> {
  log.debug({ webhook_id: id }, 'delete webhook')
  const [deleted] = await db
    .update(webhooks)
    .set({ deletedAt: new Date() })
    .where(liveWebhook(id))
    .returning()

  if (!deleted) {
    throw new NotFoundError('WEBHOOK_NOT_FOUND', 'Webhook not found')
  }

  await cacheDel(CACHE_KEYS.ACTIVE_WEBHOOKS)
  await invalidatePlanLimits()
}

/**
 * Rotate a webhook's signing secret
 * Returns the new secret (only shown once)
 */
export async function rotateWebhookSecret(
  id: WebhookId
): Promise<{ webhook: Webhook; secret: string }> {
  log.debug({ webhook_id: id }, 'rotate webhook secret')
  // Generate new secret
  const secret = generateSecret()
  const secretEncrypted = encryptWebhookSecret(secret)

  // Update webhook with new secret
  const [webhook] = await db
    .update(webhooks)
    .set({
      secret: secretEncrypted,
      updatedAt: new Date(),
    })
    .where(liveWebhook(id))
    .returning()

  if (!webhook) {
    throw new NotFoundError('WEBHOOK_NOT_FOUND', 'Webhook not found')
  }

  await cacheDel(CACHE_KEYS.ACTIVE_WEBHOOKS)

  return {
    webhook: mapWebhook(webhook),
    secret,
  }
}

/**
 * Map database webhook to service type
 */
function mapWebhook(w: typeof webhooks.$inferSelect): Webhook {
  return {
    id: w.id,
    url: w.url,
    events: w.events,
    boardIds: w.boardIds,
    status: w.status as 'active' | 'disabled',
    failureCount: w.failureCount,
    lastError: w.lastError,
    lastTriggeredAt: w.lastTriggeredAt,
    createdAt: w.createdAt,
    updatedAt: w.updatedAt,
    createdById: w.createdById,
  }
}
