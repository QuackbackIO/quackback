/**
 * Shared integration save logic.
 * Replaces the per-integration save.ts files with a single function.
 */
import { db, integrations, eq, sql } from '@/lib/server/db'
import type { PermissionKey } from '@/lib/shared/permissions'
import { assertMayResumeSync } from './sync-permissions'
import { ConflictError } from '@/lib/shared/errors'
import { installationRevision } from './sync/identity'
import { encryptSecrets } from './encryption'
import { getIntegration } from './index'
import type { IntegrationId, PrincipalId } from '@quackback/ids'
import { createServicePrincipal } from '@/lib/server/domains/principals/principal.service'

/** Overlay OAuth-returned config onto the stored blob so reconnect cannot
 *  wipe channelId / webhook ids. Exported for tests. */
export function mergeIntegrationConfig(
  existing: Record<string, unknown> | null | undefined,
  oauthConfig: Record<string, unknown> | undefined,
  tokenExpiresAt?: Date
): Record<string, unknown> {
  return {
    ...(existing ?? {}),
    ...(oauthConfig ?? {}),
    ...(tokenExpiresAt ? { tokenExpiresAt: tokenExpiresAt.toISOString() } : {}),
  }
}

export interface SaveIntegrationParams {
  principalId: PrincipalId
  /** Optional precondition captured when an external approval link was issued. */
  expectedInstallation?: string | null
  /** Dashboard connects do not have a reviewed installation revision. */
  permissions?: readonly PermissionKey[]
  accessToken?: string
  refreshToken?: string
  /** Additional provider secrets, encrypted in the same integration blob. */
  secrets?: Record<string, unknown>
  expiresIn?: number
  config?: Record<string, unknown>
}

/**
 * Save or update an integration connection.
 * Encrypts secrets, computes token expiry, and upserts the integration row.
 */
export async function saveIntegration(
  integrationType: string,
  params: SaveIntegrationParams
): Promise<IntegrationId> {
  const { principalId, accessToken, refreshToken, expiresIn, config: oauthConfig } = params

  const secrets: Record<string, unknown> = { ...(params.secrets ?? {}) }
  if (accessToken) secrets.accessToken = accessToken
  if (refreshToken) secrets.refreshToken = refreshToken

  const encryptedSecrets = encryptSecrets(secrets)
  const now = new Date()
  const tokenExpiresAt = expiresIn ? new Date(now.getTime() + expiresIn * 1000) : undefined

  let registeredConfig: Record<string, unknown> | undefined
  let integrationId: IntegrationId
  let reconnected = false
  try {
    integrationId = await db.transaction(async (tx) => {
      // Serialize connect/reconnect for this provider before reading the old config.
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtext(${`integration:${integrationType}`}))`
      )
      // Field mappings and sync progress are updated under a row lock. Take
      // that lock before reading the config to merge so a reconnect cannot
      // resurrect recently disabled fields or discard a committed change.
      const [locked] = await tx
        .select({ principalId: integrations.principalId, config: integrations.config })
        .from(integrations)
        .where(eq(integrations.integrationType, integrationType))
        .for('update')

      const existing =
        locked &&
        (await tx.query.integrations.findFirst({
          where: eq(integrations.integrationType, integrationType),
          columns: {
            principalId: true,
            config: true,
            id: true,
            connectedAt: true,
            updatedAt: true,
          },
          with: { eventMappings: { columns: { eventType: true, enabled: true } } },
        }))
      if (
        params.expectedInstallation !== undefined &&
        params.expectedInstallation !== (existing ? installationRevision(existing) : null)
      )
        throw new ConflictError(
          'INTEGRATION_RECONNECTED',
          'The connection changed during authorization. Try again.'
        )
      if (existing && params.expectedInstallation === undefined) {
        // OAuth and API handoffs revalidate both authority and revision. Direct
        // dashboard saves must check inherited subscriptions under the lock.
        const permissions = params.permissions ?? []
        assertMayResumeSync(existing.config, permissions)
        const { assertCanSubscribeToEvents } =
          await import('../domains/webhooks/webhook-event-access')
        assertCanSubscribeToEvents(
          existing.eventMappings.filter((m) => m.enabled).map((m) => m.eventType),
          { permissions, scopes: null }
        )
      }
      reconnected = !!existing

      const config = mergeIntegrationConfig(
        existing?.config as Record<string, unknown> | undefined,
        oauthConfig,
        tokenExpiresAt
      )

      // Create service principal if this is a new integration or missing one
      let integrationPrincipalId = existing?.principalId ?? null
      if (!integrationPrincipalId) {
        const displayName = `${integrationType.charAt(0).toUpperCase()}${integrationType.slice(1)} Integration`
        const servicePrincipal = await createServicePrincipal(
          {
            role: 'member',
            displayName,
            serviceMetadata: { kind: 'integration', integrationType },
          },
          tx
        )
        integrationPrincipalId = servicePrincipal.id
      }

      const [row] = await tx
        .insert(integrations)
        .values({
          integrationType,
          status: 'active',
          secrets: encryptedSecrets,
          connectedByPrincipalId: principalId,
          principalId: integrationPrincipalId,
          connectedAt: now,
          config,
        })
        .onConflictDoUpdate({
          target: [integrations.integrationType],
          set: {
            status: 'active',
            secrets: encryptedSecrets,
            connectedByPrincipalId: principalId,
            principalId: integrationPrincipalId,
            connectedAt: now,
            config,
            lastError: null,
            lastErrorAt: null,
            errorCount: 0,
            updatedAt: now,
          },
        })
        .returning({ id: integrations.id })

      if (config.fieldSync && getIntegration(integrationType)?.readCustomerPage) {
        const { startCustomerFields } = await import('./sync/customer-fields')
        await startCustomerFields(tx, {
          id: row.id,
          integrationType,
          config,
          connectedAt: now,
          status: 'active',
        })
      }
      const { registerInstall } = await import('./install-registry')
      await registerInstall(integrationType, config, accessToken)
      registeredConfig = config
      const install = getIntegration(integrationType)?.install
      const oldConfig = existing?.config as Record<string, unknown> | undefined
      const oldId = oldConfig && install?.externalId(oldConfig)
      if (oldId && oldId !== install?.externalId(config)) {
        const { enqueueJob } = await import('@/lib/server/jobs/job-queue')
        await enqueueJob({
          queue: 'integration-install-cleanup',
          payload: { type: integrationType, config: oldConfig },
          executor: tx,
          maxAttempts: 10,
        })
      }
      return row.id as IntegrationId
    })
  } catch (error) {
    if (registeredConfig) {
      try {
        // Reacquire the provider lock and check the committed install so this
        // compensation cannot remove a concurrent successful reconnect.
        const { cleanupPreviousInstall } = await import('./install-registry')
        await cleanupPreviousInstall(integrationType, registeredConfig)
      } catch (cleanupError) {
        try {
          const { enqueueJob } = await import('@/lib/server/jobs/job-queue')
          await enqueueJob({
            queue: 'integration-install-cleanup',
            payload: { type: integrationType, config: registeredConfig },
            maxAttempts: 10,
          })
        } catch (retryError) {
          throw new AggregateError(
            [error, cleanupError, retryError],
            'Integration save and routing cleanup failed'
          )
        }
      }
    }
    throw error
  }

  // Every connect path ends here (a key or URL saved from the admin app, or the
  // return leg of an OAuth flow), so the audit row is written here. Config
  // values can hold tokens and private URLs, so only their keys are kept.
  const { recordChangeByPrincipal } = await import('@/lib/server/audit/admin-change')
  await recordChangeByPrincipal(principalId, {
    event: 'integration.connected',
    target: { type: 'integration', id: integrationId },
    metadata: {
      integrationType,
      reconnected,
      configKeys: Object.keys(oauthConfig ?? {}).sort(),
    },
  })

  // Run integration-specific post-connect hook (e.g. provision feedback source)
  const definition = getIntegration(integrationType)
  if (definition?.onConnect) {
    await definition.onConnect(integrationId)
  }

  return integrationId
}
