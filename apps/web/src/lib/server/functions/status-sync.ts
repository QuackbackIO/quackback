/**
 * Server functions for managing inbound webhook (status sync) configuration.
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { integrationIdSchema, boardIdSchema } from '@quackback/ids/zod'
import { statusRuleSchema } from '@/lib/shared/status-rules'
import { policyActorFromAuth, requireAuth, assertPermission } from './auth-helpers'
import { db, integrations, eq, sql } from '@/lib/server/db'
import { getIntegrationAuth } from '@/lib/server/integrations/token-refresh'
import {
  generateWebhookSecret,
  buildWebhookCallbackUrl,
  storeWebhookConfig,
  clearWebhookConfig,
} from '@/lib/server/integrations/webhook-registration'
import type { IntegrationId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { logger } from '@/lib/server/logger'
import { ConflictError, NotFoundError, ValidationError, DomainException } from '@/lib/shared/errors'

const log = logger.child({ component: 'status-sync' })

// NOTE: the registry (`@/lib/server/integrations`) is imported DYNAMICALLY
// inside the handlers below — a top-level import would pull the whole
// provider graph (and its db/kv/jobs packages) into the client bundle
// via the createServerFn client stub, which import-protection rejects. The
// webhook-setup split is derived from the registry directly in the coverage
// test, so nothing outside a handler references it here.

const enableStatusSyncSchema = z.object({
  integrationId: z.string(),
  integrationType: z.string(),
})

const disableStatusSyncSchema = z.object({
  integrationId: z.string(),
  integrationType: z.string(),
})

const updateStatusRulesSchema = z.object({
  integrationId: integrationIdSchema,
  rules: z.array(statusRuleSchema.extend({ id: z.uuid() })).max(500),
})

const updateTicketStatusMappingsSchema = z.object({
  integrationId: z.string(),
  ticketStatusMappings: z.record(z.string(), z.string().nullable()),
})

// Ticket mappings remain independent of post rules.
const updatePushStatusMappingsSchema = z.object({
  integrationId: z.string(),
  target: z.literal('ticket'),
  pushStatusMappings: z.record(z.string(), z.string()),
})

/**
 * Enable status sync by registering an inbound webhook with the external platform.
 */
export const enableStatusSyncFn = createServerFn({ method: 'POST' })
  .validator(enableStatusSyncSchema)
  .handler(async ({ data }) => {
    log.debug(
      { integration_id: data.integrationId, integration_type: data.integrationType },
      'enable status sync'
    )
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.integrationId as IntegrationId
    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.id, integrationId),
    })

    if (!integration || integration.integrationType !== data.integrationType)
      throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')
    if (integration.status !== 'active')
      throw new ConflictError('INTEGRATION_NOT_ACTIVE', 'Integration must be active')

    const { getIntegration } = await import('@/lib/server/integrations')
    if (
      (integration.config.labelToPost as { enabled?: boolean } | undefined)?.enabled &&
      integration.config.webhookSecret &&
      integration.config.externalWebhookId
    ) {
      await db
        .update(integrations)
        .set({
          config: sql`${integrations.config} || '{"statusSyncEnabled":true}'::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, integrationId))
      return {
        success: true,
        callbackUrl: buildWebhookCallbackUrl(data.integrationType),
        isManual: false,
      }
    }
    const definition = getIntegration(data.integrationType)
    const registration = definition?.webhookRegistration
    if (!registration)
      throw new ValidationError(
        'NOT_SUPPORTED',
        'Status sync is not supported for this integration'
      )
    let secret = generateWebhookSecret()
    const callbackUrl = buildWebhookCallbackUrl(data.integrationType)
    const credentials = await getIntegrationAuth(integration.id)
    const config = credentials.config

    let externalWebhookId: string | undefined
    let secretFromProvider = false

    const accessToken = credentials.accessToken

    // A provider serving several destinations registers one webhook per
    // destination, each with its own secret stored on the destination. The
    // connection keeps only the status-sync switch.
    const multiple = definition.destination?.multiple
    if (multiple && registration !== 'manual') {
      if (!accessToken)
        throw new ConflictError(
          'INTEGRATION_RECONNECT_REQUIRED',
          'Reconnect the integration before enabling status sync'
        )
      const { ensureDestinations, registerDestinationWebhooks } =
        await import('@/lib/server/integrations/connection-destinations')
      await ensureDestinations(integration)
      const { registered, failures } = await registerDestinationWebhooks({
        integration,
        kind: multiple.kind,
        accessToken,
      })
      if (failures.length > 0 || registered === 0) {
        const reason =
          failures.length > 0
            ? failures.join('; ')
            : `No ${multiple.label.toLowerCase()} configured`
        const { recordIntegrationLastError } =
          await import('@/lib/server/integrations/webhook-registration')
        await recordIntegrationLastError(
          integrationId,
          `Failed to register webhook: ${reason}`
        ).catch(() => {})
        throw new Error(`Failed to register webhook: ${reason}`)
      }
      await db
        .update(integrations)
        .set({
          config: sql`${integrations.config} || '{"statusSyncEnabled": true}'::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, integrationId))
      return { success: true, callbackUrl, isManual: false }
    }

    // Auto-register webhook for platforms whose definition provides a
    // registration capability; 'manual' providers skip (the UI shows the
    // callback URL instead).
    if (registration !== 'manual') {
      if (!accessToken)
        throw new ConflictError(
          'INTEGRATION_RECONNECT_REQUIRED',
          'Reconnect the integration before enabling status sync'
        )
      try {
        const result = await registration.register({
          accessToken,
          config,
          callbackUrl,
          secret,
        })
        externalWebhookId = result.externalWebhookId
        if (result.webhookSecret) {
          secret = result.webhookSecret
          secretFromProvider = true
        }
      } catch (error) {
        log.error(
          { err: error, integration_type: data.integrationType },
          'webhook registration failed'
        )
        const { recordIntegrationLastError } =
          await import('@/lib/server/integrations/webhook-registration')
        const raw = error instanceof Error ? error.message : 'Unknown error'
        await recordIntegrationLastError(integrationId, `Failed to register webhook: ${raw}`).catch(
          () => {}
        )
        // A refusal written for the admin (pick a project first, the account
        // needs admin rights) goes back as it is.
        if (error instanceof DomainException && error.statusCode < 500) throw error
        // Providers reject a second webhook at the same callback URL (Linear:
        // "url not unique"; GitHub: "Hook already exists"). This means a prior
        // status-sync webhook was left registered — surface an actionable
        // message instead of the raw provider text.
        const isDuplicate = /not unique|already exists|already registered|duplicate/i.test(raw)
        if (isDuplicate) {
          throw new ConflictError(
            'STATUS_SYNC_WEBHOOK_EXISTS',
            'A status-sync webhook is already registered with this provider for this workspace. ' +
              'Turn status sync off, then on again to replace it, or remove the existing webhook in the provider first.',
            error
          )
        }
        throw new Error(`Failed to register webhook: ${raw}`, { cause: error })
      }
    }

    // The registered callback URL is kept for providers whose signature covers it.
    await storeWebhookConfig(
      integrationId,
      secret,
      externalWebhookId,
      registration === 'manual' ? undefined : callbackUrl,
      secretFromProvider
    )

    return {
      success: true,
      callbackUrl,
      // For manual platforms, return the URL so the UI can display it
      isManual: registration === 'manual',
    }
  })

/**
 * Disable status sync by removing the webhook from the external platform.
 */
export const disableStatusSyncFn = createServerFn({ method: 'POST' })
  .validator(disableStatusSyncSchema)
  .handler(async ({ data }) => {
    log.debug(
      { integration_id: data.integrationId, integration_type: data.integrationType },
      'disable status sync'
    )
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.integrationId as IntegrationId
    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.id, integrationId),
    })

    if (!integration || integration.integrationType !== data.integrationType)
      throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')

    const credentials = await getIntegrationAuth(integration.id)
    const config = credentials.config
    if ((integration.config.labelToPost as { enabled?: boolean } | undefined)?.enabled) {
      await db
        .update(integrations)
        .set({
          config: sql`${integrations.config} || '{"statusSyncEnabled":false}'::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(integrations.id, integrationId))
      return { success: true }
    }
    if (data.integrationType === 'github') {
      const { getLiveGitHubConnectionAccount } =
        await import('@/lib/server/domains/channel-accounts/github-connection')
      if (await getLiveGitHubConnectionAccount()) {
        await db
          .update(integrations)
          .set({
            config: { ...config, statusSyncEnabled: false },
            updatedAt: new Date(),
          })
          .where(eq(integrations.id, integrationId))
        return { success: true }
      }
    }
    // One webhook per destination: remove each (best effort) and forget it,
    // except where something other than status sync still listens (GitHub:
    // a repository with assignee sync on).
    const { getIntegration } = await import('@/lib/server/integrations')
    const multiple = getIntegration(data.integrationType)?.destination?.multiple
    if (multiple) {
      const {
        listDestinations,
        unregisterDestinationWebhook,
        destinationConfig,
        ensureDestinations,
      } = await import('@/lib/server/integrations/connection-destinations')
      // A hook that stays must carry its own secret before the connection's
      // legacy one is cleared below.
      await ensureDestinations(integration)
      const statusSyncOff = { config: { ...config, statusSyncEnabled: false } }
      for (const destination of await listDestinations(integrationId, multiple.kind)) {
        if (!destination.externalWebhookId && !destination.secrets) continue
        if (await multiple.webhookWanted?.(destinationConfig(statusSyncOff, destination))) continue
        await unregisterDestinationWebhook({
          integration,
          destination,
          accessToken: credentials.accessToken,
        })
      }
      await clearWebhookConfig(integrationId)
      return { success: true }
    }

    const externalWebhookId = config.externalWebhookId as string | undefined

    // Clean up external webhook if one was registered
    if (externalWebhookId && integration.secrets) {
      try {
        const secrets = credentials
        if (secrets.accessToken) {
          const registration = getIntegration(data.integrationType)?.webhookRegistration
          if (registration && registration !== 'manual') {
            await registration.unregister({
              accessToken: secrets.accessToken,
              config,
              externalWebhookId,
            })
          }
        }
      } catch (error) {
        log.error({ err: error, integration_type: data.integrationType }, 'webhook deletion failed')
        // Continue with cleanup even if external deletion fails
      }
    }

    await clearWebhookConfig(integrationId)
    return { success: true }
  })

const labelBase = z.object({
  integrationId: integrationIdSchema,
  integrationType: z.enum(['linear', 'jira']),
})
export const saveLabelToPostFn = createServerFn({ method: 'POST' })
  .validator(
    z.discriminatedUnion('enabled', [
      labelBase.extend({ enabled: z.literal(false) }),
      labelBase.extend({
        enabled: z.literal(true),
        label: z.string().trim().min(1).max(80),
        boardId: boardIdSchema,
      }),
    ])
  )
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    if (data.enabled) assertPermission(auth, PERMISSIONS.POST_CREATE)
    const { saveLabelSettings } = await import('@/lib/server/integrations/label-settings')
    return saveLabelSettings(data, await policyActorFromAuth(auth))
  })

export const fetchStatusRuleBoardsFn = createServerFn({ method: 'GET' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
  const { statusRuleBoards } = await import('@/lib/server/integrations/status-rules.service')
  return statusRuleBoards(await policyActorFromAuth(auth))
})

/** A single save replaces both post mapping directions together. */
export const updateStatusRulesFn = createServerFn({ method: 'POST' })
  .validator(updateStatusRulesSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { saveStatusRules } = await import('@/lib/server/integrations/status-rules.service')
    return saveStatusRules(data.integrationId, data.rules, await policyActorFromAuth(auth))
  })

/** Ticket statuses use the original mapping format. */
export const updateTicketStatusMappingsFn = createServerFn({ method: 'POST' })
  .validator(updateTicketStatusMappingsSchema)
  .handler(async ({ data }) => {
    log.debug(
      {
        integration_id: data.integrationId,
        mapping_count: Object.keys(data.ticketStatusMappings).length,
      },
      'update ticket status mappings'
    )
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.integrationId as IntegrationId
    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.id, integrationId),
      columns: { config: true },
    })

    if (!integration) throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')

    const existingConfig = (integration.config ?? {}) as Record<string, unknown>
    await db
      .update(integrations)
      .set({
        config: { ...existingConfig, ticketStatusMappings: data.ticketStatusMappings },
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, integrationId))

    return { success: true }
  })

// Ticket review proposals still use their existing, separate map.
export const updatePushStatusMappingsFn = createServerFn({ method: 'POST' })
  .validator(updatePushStatusMappingsSchema)
  .handler(async ({ data }) => {
    log.debug(
      { integration_id: data.integrationId, target: data.target },
      'update push status mappings'
    )
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integrationId = data.integrationId as IntegrationId
    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.id, integrationId),
      columns: { config: true },
    })
    if (!integration) throw new NotFoundError('INTEGRATION_NOT_FOUND', 'Integration not found')

    const existingConfig = (integration.config ?? {}) as Record<string, unknown>
    await db
      .update(integrations)
      .set({
        config: { ...existingConfig, ticketPushStatusMappings: data.pushStatusMappings },
        updatedAt: new Date(),
      })
      .where(eq(integrations.id, integrationId))

    return { success: true }
  })
