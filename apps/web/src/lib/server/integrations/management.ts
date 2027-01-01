import type { PermissionKey } from '@/lib/shared/permissions'
import { assertMayResumeSync } from './sync-permissions'
import { ConflictError, NotFoundError } from '@/lib/shared/errors'
import { db, integrations, integrationEventMappings, eq, and, sql } from '@/lib/server/db'
import type { IntegrationId } from '@quackback/ids'
import { logger } from '@/lib/server/logger'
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
type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0]
async function transaction(
  id: IntegrationId,
  expected: string | undefined,
  write: (tx: Transaction, row: Installation) => Promise<void>,
  touchMappings = true
) {
  const row = await db.query.integrations.findFirst({ where: eq(integrations.id, id) })
  if (!row) throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')
  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`integration:${row.integrationType}`}))`
    )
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
  tx: Transaction,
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
  permissions: Permissions
) {
  const integrationId = data.id as IntegrationId

  const integration = await transaction(
    integrationId,
    expected,
    async (tx, integration) => {
      const move = data.enabled || data.config?.channelId !== undefined
      if (move) assertMayResumeSync(integration.config, permissions)
      await reviewDeliveries(
        tx,
        integration.id,
        permissions,
        data.eventMappings?.filter((m) => m.enabled).map((m) => m.eventType) ?? [],
        move ? {} : undefined
      )
      const updates: Partial<typeof integrations.$inferInsert> = {
        updatedAt: touched(integration),
      }

      if (data.enabled !== undefined) {
        updates.status = data.enabled ? 'active' : 'paused'
      }

      if (data.config) {
        const existingConfig = (integration.config as Record<string, unknown>) || {}
        updates.config = { ...existingConfig, ...data.config }
      }

      await tx.update(integrations).set(updates).where(eq(integrations.id, integrationId))
      // A provider serving several destinations also keeps a row for each, so
      // choosing one nobody synced yet starts syncing it.
      if (typeof data.config?.channelId === 'string') {
        const { ensureDestinations } =
          await import('@/lib/server/integrations/connection-destinations')
        await ensureDestinations({ ...integration, config: updates.config ?? {} }, tx)
      }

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
  )
  // A provider serving several destinations repeats its default mappings for
  // each of them, so the same switch covers every repository. A new default
  // repository changes which ones repeat it.
  if (data.eventMappings?.length || data.config?.channelId !== undefined) {
    const { getIntegration } = await import('@/lib/server/integrations')
    const multiple = getIntegration(integration.integrationType)?.destination?.multiple
    if (multiple) {
      const { mirrorDestinationEventMappings } =
        await import('@/lib/server/integrations/destination-admin')
      await mirrorDestinationEventMappings(integrationId)
    }
    // A default chosen here may be new to the connection: give it its webhook.
    if (multiple?.onConfigChanged && typeof data.config?.channelId === 'string') {
      const { findDestination } = await import('@/lib/server/integrations/connection-destinations')
      const chosen = await findDestination(integrationId, multiple.kind, {
        externalId: data.config.channelId,
      })
      if (chosen) await multiple.onConfigChanged(chosen)
    }
  }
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
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtext(${`integration:${integration.integrationType}`}))`
    )
    const current = await tx.query.integrations.findFirst({
      where: eq(integrations.id, integrationId),
    })
    if (!current) return
    if (
      (expected !== undefined && installationRevision(current) !== expected) ||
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
