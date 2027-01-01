/**
 * Shared webhook registration utilities.
 *
 * Generates webhook secrets and callback URLs for inbound webhook registration.
 */

import { randomBytes } from 'crypto'
import { config } from '@/lib/server/config'
import { db, integrations, eq, sql, type Transaction, type Database } from '@/lib/server/db'
import type { IntegrationId } from '@quackback/ids'

/**
 * Generate a random webhook secret (32 bytes hex = 64 chars).
 */
export function generateWebhookSecret(): string {
  return randomBytes(32).toString('hex')
}

/**
 * Build the callback URL for an integration type.
 */
export function buildWebhookCallbackUrl(integrationType: string): string {
  return `${config.baseUrl}/api/integrations/${integrationType}/webhook`
}

/**
 * Store webhook registration details in the integration config.
 * `webhookSecretFromProvider` marks a secret the provider issued at registration
 * (ClickUp, Asana); an install enabled before that was kept lacks the mark.
 */
export async function storeWebhookConfig(
  integrationId: IntegrationId,
  webhookSecret: string,
  externalWebhookId?: string,
  webhookCallbackUrl?: string,
  webhookSecretFromProvider = false
): Promise<void> {
  const integration = await db.query.integrations.findFirst({
    where: eq(integrations.id, integrationId),
    columns: { config: true },
  })
  if (!integration) return

  const { webhookSecretFromProvider: _stale, ...existingConfig } = (integration.config ??
    {}) as Record<string, unknown>
  await db
    .update(integrations)
    .set({
      config: {
        ...existingConfig,
        webhookSecret,
        statusSyncEnabled: true,
        ...(externalWebhookId ? { externalWebhookId } : {}),
        ...(webhookCallbackUrl ? { webhookCallbackUrl } : {}),
        ...(webhookSecretFromProvider ? { webhookSecretFromProvider } : {}),
      },
      updatedAt: new Date(),
    })
    .where(eq(integrations.id, integrationId))
}

/**
 * Remove webhook config when status sync is disabled.
 */
/** Persist a delivery/registration error so IntegrationHealthPanel can show it. */
export async function recordIntegrationLastError(
  integrationId: IntegrationId,
  message: string,
  executor: Database | Transaction = db
): Promise<void> {
  await executor
    .update(integrations)
    .set({ lastError: message.slice(0, 1000), lastErrorAt: new Date(), updatedAt: new Date() })
    .where(eq(integrations.id, integrationId))
}

export async function clearIntegrationLastError(
  integrationId: IntegrationId,
  executor: Database | Transaction = db
): Promise<void> {
  await executor
    .update(integrations)
    .set({ lastError: null, lastErrorAt: null, updatedAt: new Date() })
    .where(eq(integrations.id, integrationId))
}

/**
 * Persist webhook ids without flipping status-sync on. Inbox enablement
 * registers the same GitHub hook for issue comments and must not imply
 * tracker status sync is configured.
 */
export async function storeWebhookIds(
  integrationId: IntegrationId,
  webhookSecret: string,
  externalWebhookId?: string,
  executor: Database | Transaction = db
): Promise<void> {
  // GitHub inbox setup can race administrator edits. Merge the hook IDs on
  // the database side without restoring an older status configuration.
  const fields = { webhookSecret, ...(externalWebhookId ? { externalWebhookId } : {}) }
  await executor
    .update(integrations)
    .set({
      config: sql`coalesce(${integrations.config}, '{}'::jsonb) || ${JSON.stringify(fields)}::jsonb`,
      updatedAt: sql`greatest(clock_timestamp(), ${integrations.updatedAt} + interval '1 millisecond')`,
    })
    .where(eq(integrations.id, integrationId))
}

export async function clearWebhookConfig(integrationId: IntegrationId): Promise<void> {
  const integration = await db.query.integrations.findFirst({
    where: eq(integrations.id, integrationId),
    columns: { config: true },
  })
  if (!integration) return

  const existingConfig = (integration.config ?? {}) as Record<string, unknown>
  const {
    webhookSecret: _,
    externalWebhookId: __,
    statusSyncEnabled: ___,
    externalWebhookExpiresAt: ____,
    externalWebhookRetryAt: _____,
    webhookCallbackUrl: ______,
    webhookSecretFromProvider: _______,
    ...rest
  } = existingConfig
  await db
    .update(integrations)
    .set({ config: rest, updatedAt: new Date() })
    .where(eq(integrations.id, integrationId))
}
