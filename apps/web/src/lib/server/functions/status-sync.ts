/**
 * Server functions for managing inbound webhook (status sync) configuration.
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { integrationIdSchema, boardIdSchema } from '@quackback/ids/zod'
import { statusRuleSchema } from '@/lib/shared/status-rules'
import { policyActorFromAuth, requireAuth, assertPermission } from './auth-helpers'
import type { IntegrationId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'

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

export const enableStatusSyncFn = createServerFn({ method: 'POST' })
  .validator(enableStatusSyncSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { assertStatusAuthority } = await import('@/lib/server/integrations/sync-permissions')
    assertStatusAuthority(auth.permissions)
    const sync = await import('@/lib/server/integrations/status-sync')
    const id = data.integrationId as IntegrationId
    const { callbackUrl, isManual } = await sync.switchSync(id, true, data.integrationType)
    return { success: true, callbackUrl, isManual }
  })

export const disableStatusSyncFn = createServerFn({ method: 'POST' })
  .validator(disableStatusSyncSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { assertStatusAuthority } = await import('@/lib/server/integrations/sync-permissions')
    assertStatusAuthority(auth.permissions)
    const sync = await import('@/lib/server/integrations/status-sync')
    const id = data.integrationId as IntegrationId
    await sync.switchSync(id, false, data.integrationType)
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
    const { assertStatusAuthority } = await import('@/lib/server/integrations/sync-permissions')
    assertStatusAuthority(auth.permissions)
    const { saveStatusRules } = await import('@/lib/server/integrations/status-rules.service')
    return saveStatusRules(data.integrationId, data.rules, await policyActorFromAuth(auth))
  })

export const updateTicketStatusMappingsFn = createServerFn({ method: 'POST' })
  .validator(updateTicketStatusMappingsSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { assertStatusAuthority } = await import('@/lib/server/integrations/sync-permissions')
    assertStatusAuthority(auth.permissions)
    const sync = await import('@/lib/server/integrations/status-sync')
    const id = data.integrationId as IntegrationId
    await sync.changeMappings(id, { ticketStatusMappings: data.ticketStatusMappings })
    return { success: true }
  })

export const updatePushStatusMappingsFn = createServerFn({ method: 'POST' })
  .validator(updatePushStatusMappingsSchema)
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { assertStatusAuthority } = await import('@/lib/server/integrations/sync-permissions')
    assertStatusAuthority(auth.permissions)
    const sync = await import('@/lib/server/integrations/status-sync')
    const id = data.integrationId as IntegrationId
    await sync.changeMappings(id, { ticketPushStatusMappings: data.pushStatusMappings })
    return { success: true }
  })
