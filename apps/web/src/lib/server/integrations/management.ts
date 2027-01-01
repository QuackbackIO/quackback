import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { assertMayResumeSync } from './sync-permissions'
import { ConflictError, ForbiddenError, NotFoundError } from '@/lib/shared/errors'
import {
  db,
  integrations,
  integrationEventMappings,
  eq,
  and,
  sql,
  type Transaction,
  type Database,
} from '@/lib/server/db'
import type { IntegrationId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
import { afterCommit } from '@/lib/server/workspaces/after-commit'
import { withProviderLock } from './provider-lock'
import { getIntegrationAuth } from './token-refresh'
import { movesGitHubInbox, prepareWebhookMove, retireWebhookIfUnused } from './destination-webhook'
import { installationRevision } from './sync/identity'
import type {
  UpdateIntegrationInput,
  DeleteIntegrationInput,
  AddNotificationChannelInput,
  UpdateNotificationChannelInput,
  RemoveNotificationChannelInput,
} from '@/lib/server/functions/integrations'

const log = logger.child({ component: 'integration-management' })
type Installation = typeof integrations.$inferSelect
export const touched = (row: Installation) =>
  new Date(Math.max(Date.now(), (row.updatedAt?.getTime() ?? 0) + 1))
async function transaction(
  id: IntegrationId,
  expected: string | undefined,
  write: (tx: Transaction, row: Installation) => Promise<void>,
  touchMappings = true
) {
  const row = await db.query.integrations.findFirst({ where: eq(integrations.id, id) })
  if (!row) throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')
  return withProviderLock(row.integrationType, async (tx) => {
    await tx.execute(sql`SELECT id FROM integrations WHERE ${eq(integrations.id, id)} FOR UPDATE`)
    const current = await tx.query.integrations.findFirst({ where: eq(integrations.id, id) })
    if (!current) throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')
    if (expected !== undefined && installationRevision(current) !== expected)
      throw new ConflictError(
        'INTEGRATION_RECONNECTED',
        'The connection changed. Reload it before continuing.'
      )
    await write(tx, current)
    if (touchMappings)
      await tx
        .update(integrations)
        .set({ updatedAt: touched(current) })
        .where(eq(integrations.id, id))
    return current
  })
}
/** Shared transaction for webhook registration and status mappings. */
export function changeStatusSync(
  id: IntegrationId,
  expected: string | undefined,
  change: (tx: Transaction, row: Installation) => Promise<Record<string, unknown>>
) {
  return transaction(
    id,
    expected,
    async (tx, current) => {
      const config = await change(tx, current)
      await tx
        .update(integrations)
        .set({ config, updatedAt: touched(current) })
        .where(eq(integrations.id, id))
    },
    false
  )
}
async function invalidate() {
  const { cacheDel, CACHE_KEYS } = await import('@/lib/server/cache')
  await cacheDel(CACHE_KEYS.INTEGRATION_MAPPINGS)
}

type Permissions = readonly PermissionKey[]
async function reviewDeliveries(
  tx: Transaction | Database,
  id: IntegrationId,
  permissions: Permissions,
  enabled: string[],
  existing?: { channel?: string }
) {
  const { assertCanSubscribeToEvents } = await import('../domains/webhooks/webhook-event-access')
  const events = new Set(enabled)
  if (existing) {
    const stored = await tx.query.integrations.findFirst({
      where: eq(integrations.id, id),
      columns: { id: true },
      with: {
        eventMappings: { columns: { eventType: true, targetKey: true, enabled: true } },
      },
    })
    for (const mapping of stored?.eventMappings ?? []) {
      if (
        mapping.enabled &&
        (existing.channel === undefined || existing.channel === mapping.targetKey)
      )
        events.add(mapping.eventType)
    }
  }
  assertCanSubscribeToEvents([...events], { permissions, scopes: null })
}

export async function updateInstallation(
  data: UpdateIntegrationInput,
  expected: string | undefined,
  permissions: Permissions,
  requirePermission = (permission: PermissionKey) => {
    if (!permissions.includes(permission))
      throw new ForbiddenError('FORBIDDEN', `Requires the '${permission}' permission`).requiring({
        permission,
      })
  }
) {
  const integrationId = data.id as IntegrationId

  async function review(integration: Installation, tx: Transaction | Database = db) {
    const move =
      data.enabled ||
      data.config?.channelId !== undefined ||
      (integration.integrationType === 'trello' && data.config?.boardId !== undefined)
    if (move) assertMayResumeSync(integration.config, permissions)
    await reviewDeliveries(
      tx,
      integration.id,
      permissions,
      data.eventMappings?.filter((m) => m.enabled).map((m) => m.eventType) ?? [],
      move ? {} : undefined
    )
    const inboxEnabled = await movesGitHubInbox(integration, data.config?.channelId, tx)
    if (inboxEnabled) requirePermission(PERMISSIONS.CHANNEL_ACCOUNT_MANAGE)
    return inboxEnabled
  }

  const destination = data.config?.channelId !== undefined || data.config?.boardId !== undefined
  const webhook =
    destination && data.config
      ? await prepareWebhookMove(integrationId, data.config, expected, review)
      : undefined
  const integration = await transaction(
    integrationId,
    webhook?.revision ?? expected,
    async (tx, integration) => {
      const inboxEnabled = await review(integration, tx)
      const updates: Partial<typeof integrations.$inferInsert> = {
        updatedAt: touched(integration),
      }

      if (data.enabled !== undefined) {
        updates.status = data.enabled ? 'active' : 'paused'
      }

      if (data.config) {
        const existingConfig = (integration.config as Record<string, unknown>) || {}
        updates.config = { ...existingConfig, ...data.config }
        if (webhook?.register) {
          await webhook.register(updates.config, inboxEnabled)
          const { finish } = webhook
          await afterCommit(() => finish?.(true))
        }
      }

      await tx.update(integrations).set(updates).where(eq(integrations.id, integrationId))

      // Batch upsert all event mappings in a single query
      if (data.eventMappings && data.eventMappings.length > 0) {
        await tx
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
      }
    },
    false
  ).catch(async (error) => {
    await webhook?.finish?.(false)
    throw error
  })
  await invalidate()
  return integration
}

export async function disconnectInstallation(data: DeleteIntegrationInput, expected?: string) {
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
  const registration = definition?.webhookRegistration
  let revision = expected
  let refreshed = false
  if (
    definition?.refreshToken &&
    registration &&
    registration !== 'manual' &&
    integration.config.externalWebhookId
  ) {
    const reviewed = installationRevision(integration)
    revision ??= reviewed
    if (revision === reviewed) {
      // Unreadable credentials must not prevent a local disconnect.
      const auth = await getIntegrationAuth(integrationId).catch(() => undefined)
      if (auth?.refreshed?.before === reviewed) {
        revision = auth.refreshed.after
        refreshed = true
      }
    }
  }
  await withProviderLock(integration.integrationType, async (tx) => {
    await tx.execute(
      sql`SELECT id FROM integrations WHERE ${eq(integrations.id, integrationId)} FOR UPDATE`
    )
    const current = await tx.query.integrations.findFirst({
      where: eq(integrations.id, integrationId),
    })
    if (!current) return
    if (
      (revision !== undefined && installationRevision(current) !== revision) ||
      (!refreshed && current.secrets !== integration.secrets) ||
      current.connectedAt?.getTime() !== integration.connectedAt?.getTime()
    )
      throw new ConflictError(
        'INTEGRATION_RECONNECTED',
        'Integration was reconnected. Reload before disconnecting.'
      )
    const managed =
      registration !== 'manual' && current.config.externalWebhookId ? registration : undefined
    const secrets = current.secrets
    if (secrets && (definition?.onDisconnect || managed)) {
      const cleanup = async () => {
        try {
          const decrypted = decryptSecrets(secrets)
          const token = decrypted.accessToken
          if (managed && typeof token === 'string')
            await retireWebhookIfUnused(current.integrationType, managed, token, current.config)
          await definition?.onDisconnect?.(decrypted, current.config, credentials)
        } catch (err) {
          log.error({ err, integration_type: current.integrationType }, 'onDisconnect failed')
        }
      }
      if (managed) await afterCommit(cleanup)
      else await cleanup()
    }
    const { unregisterInstall } = await import('@/lib/server/integrations/install-registry')
    await unregisterInstall(
      current.integrationType,
      (current.config ?? {}) as Record<string, unknown>
    )
    await tx.delete(integrations).where(eq(integrations.id, integrationId))
  })

  await invalidate()
  // A disconnected integration may be the fix for an integrations plan limit.
  const { invalidatePlanLimits } =
    await import('@/lib/server/domains/plan-limits/plan-limits.cache')
  await invalidatePlanLimits()
  return integration
}

export async function addChannel(
  data: AddNotificationChannelInput,
  expected: string | undefined,
  permissions: Permissions
) {
  const integrationId = data.integrationId as IntegrationId
  const { validateIntegrationDestination } = await import('@/lib/server/integrations/destination')
  await validateIntegrationDestination(integrationId, { channelId: data.channelId })
  const filters = data.boardIds?.length ? { boardIds: data.boardIds } : null

  await transaction(integrationId, expected, async (tx) => {
    await reviewDeliveries(tx, integrationId, permissions, data.events, {
      channel: data.channelId,
    })
    await tx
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
  })
  await invalidate()
}

export async function changeChannel(
  data: UpdateNotificationChannelInput,
  expected: string | undefined,
  permissions: Permissions
) {
  const integrationId = data.integrationId as IntegrationId
  const { validateIntegrationDestination } = await import('@/lib/server/integrations/destination')
  await validateIntegrationDestination(integrationId, { channelId: data.channelId })
  const filters = data.boardIds?.length ? { boardIds: data.boardIds } : null

  // Upsert event mappings for this channel
  await transaction(integrationId, expected, async (tx) => {
    await reviewDeliveries(
      tx,
      integrationId,
      permissions,
      data.events.filter((e) => e.enabled).map((e) => e.eventType),
      { channel: data.channelId }
    )
    await tx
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
    await tx
      .update(integrationEventMappings)
      .set({ filters, updatedAt: new Date() })
      .where(
        and(
          eq(integrationEventMappings.integrationId, integrationId),
          eq(integrationEventMappings.targetKey, data.channelId)
        )
      )
  })
  await invalidate()
}

export async function removeChannel(data: RemoveNotificationChannelInput, expected?: string) {
  const integrationId = data.integrationId as IntegrationId

  await transaction(integrationId, expected, async (tx) => {
    await tx
      .delete(integrationEventMappings)
      .where(
        and(
          eq(integrationEventMappings.integrationId, integrationId),
          eq(integrationEventMappings.targetKey, data.channelId)
        )
      )
  })
  await invalidate()
}
