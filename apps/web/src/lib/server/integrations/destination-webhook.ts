import type { IntegrationId } from '@quackback/ids'
import { db, eq, integrations, type Database, type Transaction } from '@/lib/server/db'
import { logger } from '@/lib/server/logger'
import { ConflictError } from '@/lib/shared/errors'
import { jiraProjectRef } from '@/integrations/jira/server/webhook-registration'
import type { IntegrationDefinition } from './types'
import { installationRevision } from './sync/identity'
import { withProviderLock } from './provider-lock'
import { getIntegrationAuth } from './token-refresh'
import {
  buildWebhookCallbackUrl,
  generateWebhookSecret,
  recordIntegrationLastError,
} from './webhook-registration'

type Config = Record<string, unknown>
type Registration = Exclude<IntegrationDefinition['webhookRegistration'], 'manual' | undefined>
const log = logger.child({ component: 'destination-webhook' })

function target(type: string, config: Config) {
  switch (type) {
    case 'github':
      return String(config.channelId ?? '').toLowerCase()
    case 'jira':
      return jiraProjectRef(config.channelId)
    case 'asana':
    case 'linear':
      return config.channelId
    case 'trello':
      return config.boardId
  }
}

export async function movesGitHubInbox(
  row: typeof integrations.$inferSelect,
  channelId: string | undefined,
  executor: Database | Transaction = db
) {
  if (
    row.integrationType !== 'github' ||
    channelId === undefined ||
    target('github', row.config) === channelId.toLowerCase()
  )
    return false
  const { getLiveGitHubConnectionAccount } =
    await import('../domains/channel-accounts/github-connection')
  return !!(await getLiveGitHubConnectionAccount(executor))
}

export async function retireWebhookIfUnused(
  type: string,
  registration: Registration,
  accessToken: string,
  config: Config
) {
  const externalWebhookId = config.externalWebhookId
  if (typeof externalWebhookId !== 'string') return true
  return withProviderLock(type, async (tx) => {
    const current = await tx.query.integrations.findFirst({
      where: eq(integrations.integrationType, type),
    })
    if (current?.config.externalWebhookId === externalWebhookId) return true
    try {
      await registration.unregister({ accessToken, config, externalWebhookId })
      return true
    } catch {
      log.warn('Could not remove integration webhook')
      return false
    }
  })
}

// Refresh before locking, as in switchSync. Register only after the locked
// permission checks, then retire the unused hook once the write settles.
export async function prepareWebhookMove(
  id: IntegrationId,
  changes: Config,
  expected: string | undefined,
  review: (row: typeof integrations.$inferSelect) => Promise<boolean>
) {
  const row = await db.query.integrations.findFirst({ where: eq(integrations.id, id) })
  if (!row) return
  const { config, integrationType: type } = row
  const next = { ...config, ...changes }
  const destination = target(type, next)
  if (destination === undefined) return
  const revision = installationRevision(row)
  if (expected !== undefined && expected !== revision) return
  if (target(type, config) === destination) return { revision }
  if (type !== 'github' && !config.externalWebhookId && config.statusSyncEnabled !== true)
    return { revision }

  const { getIntegration } = await import('./index')
  const definition = getIntegration(type)
  const registration = definition?.webhookRegistration
  if (!registration || registration === 'manual') return { revision }
  // Refresh can itself contact the provider. Recheck under the lock before registering.
  if (definition.refreshToken) await review(row)
  const { accessToken, refreshed } = await getIntegrationAuth(id)
  let replacement: Config | undefined
  return {
    revision: refreshed?.before === revision ? refreshed.after : revision,
    async register(updated: Config, inboxEnabled: boolean) {
      if (!config.externalWebhookId && !inboxEnabled && config.statusSyncEnabled !== true) return
      if (!accessToken)
        throw new ConflictError(
          'INTEGRATION_RECONNECT_REQUIRED',
          'Reconnect the integration and try again.'
        )
      // Linear requires unique callback URLs. Reusing the current URL would
      // trigger orphan recovery and delete the working hook before the save.
      let callbackUrl = buildWebhookCallbackUrl(type)
      if (type === 'linear') callbackUrl += '?team=' + encodeURIComponent(String(updated.channelId))
      const secret = generateWebhookSecret()
      try {
        const result = await registration.register({
          accessToken,
          config: updated,
          callbackUrl,
          secret,
          inboxEnabled,
        })
        if (!result.externalWebhookId) throw new Error('Missing webhook ID')
        updated.externalWebhookId = result.externalWebhookId
        updated.webhookSecret = result.webhookSecret ?? secret
        updated.webhookCallbackUrl = callbackUrl
        if (result.webhookSecret) updated.webhookSecretFromProvider = true
        delete updated.externalWebhookExpiresAt
        delete updated.externalWebhookRetryAt
        replacement = updated
      } catch {
        throw new ConflictError(
          'WEBHOOK_REGISTRATION_FAILED',
          'Could not register the webhook. The previous destination is unchanged.'
        )
      }
    },
    async finish(saved: boolean) {
      if (!replacement || replacement.externalWebhookId === config.externalWebhookId) return
      const unused = saved ? config : replacement
      if (!unused.externalWebhookId) return
      const removed = await retireWebhookIfUnused(type, registration, accessToken, unused)
      if (!removed && saved)
        await recordIntegrationLastError(
          id,
          'Remove the previous webhook in the provider settings.'
        )
    },
  }
}
