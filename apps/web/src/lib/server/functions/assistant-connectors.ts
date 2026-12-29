/**
 * Agent Connectors CRUD + refresh. All gate on either AI permission. Secrets never
 * return to the client.
 */
import { z } from 'zod'
import { connectorGuard } from '@/lib/server/domains/assistant/connectors/connector-access'
import { createServerFn } from '@tanstack/react-start'
import { getRequestHeaders } from '@tanstack/react-start/server'
import type { ConnectorId } from '@quackback/ids'
import {
  connectorCreateInputSchema,
  connectorUpdateInputSchema,
  type BuiltinConnectorDTO,
} from '@/lib/shared/assistant/connectors'
import { logger } from '@/lib/server/logger'
import { recordAuditEvent, actorFromAuth } from '@/lib/server/audit/log'
import { requireAuth, assertAnyPermission, assertPermission } from './auth-helpers'
import { AI_ANY_PERMISSIONS, aiPermissionsForAssignments } from '@/lib/shared/ai-permissions'

const log = logger.child({ component: 'assistant-connectors' })

async function loadBuiltinConnector(): Promise<BuiltinConnectorDTO> {
  const { resolveToolSpecs } = await import('@/lib/server/domains/assistant/assistant.toolspec')
  const specs = await resolveToolSpecs()
  return {
    id: 'quackback',
    name: 'Quackback',
    builtin: true,
    tools: specs
      .filter((spec) => spec.risk !== 'control')
      .map((spec) => ({
        name: spec.name,
        label: spec.label,
        description: spec.description,
        group: spec.risk === 'write' ? 'write' : 'read',
      })),
  }
}

const idSchema = z.object({ id: z.string().min(1) })

export const listConnectorsFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('list connectors')
  assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)

  const { listConnectors, toConnectorDTO } =
    await import('@/lib/server/domains/assistant/connectors/connectors.service')
  const builtin = await loadBuiltinConnector()
  const rows = await listConnectors()
  return { builtin, connectors: rows.map(toConnectorDTO) }
})

export const getConnectorFn = createServerFn({ method: 'GET' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    assertAnyPermission(await requireAuth(), AI_ANY_PERMISSIONS)
    if (data.id === 'quackback') {
      return { builtin: await loadBuiltinConnector(), connector: null }
    }
    const { getConnector, toConnectorDTO } =
      await import('@/lib/server/domains/assistant/connectors/connectors.service')
    const row = await getConnector(data.id as ConnectorId)
    return { builtin: null, connector: row ? toConnectorDTO(row) : null }
  })

export const createConnectorFn = createServerFn({ method: 'POST' })
  .validator(connectorCreateInputSchema)
  .handler(async ({ data }) => {
    log.info('create connector')
    const ctx = await requireAuth()
    assertAnyPermission(ctx, AI_ANY_PERMISSIONS)
    for (const needed of aiPermissionsForAssignments(data.assignments))
      assertPermission(ctx, needed)
    const { createConnector, toConnectorDTO, ConnectorOAuthRequiredError } =
      await import('@/lib/server/domains/assistant/connectors/connectors.service')
    const audit = async (id: string, after: Record<string, unknown>) => {
      await recordAuditEvent({
        event: 'assistant.connector.created',
        actor: actorFromAuth(ctx),
        headers: getRequestHeaders(),
        target: { type: 'connector', id },
        after,
      })
    }
    try {
      const row = await createConnector({ ...data, createdByPrincipalId: ctx.principal.id })
      await audit(row.id, { name: row.name, url: row.url, authMode: row.authMode })
      return toConnectorDTO(row)
    } catch (err) {
      if (!(err instanceof ConnectorOAuthRequiredError)) throw err
      const row = err.row
      const { startConnectorOAuth } =
        await import('@/lib/server/domains/assistant/connectors/oauth-provider')
      const headers = getRequestHeaders()
      const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? 'localhost'
      const proto = headers.get('x-forwarded-proto') ?? 'https'
      const request = new Request(`${proto}://${host}/oauth/connector/callback`, { headers })
      const guard = connectorGuard(new Set(ctx.permissions))
      const { authorizationUrl } = await startConnectorOAuth(
        row.id,
        request,
        { principalId: ctx.principal.id },
        guard
      ).catch(async (startError: unknown) => {
        // The dialog stays open with the reason. Leaving the row behind would
        // refuse the next try for using the same name.
        const { deleteConnector } =
          await import('@/lib/server/domains/assistant/connectors/connectors.health')
        await deleteConnector(row.id, guard)
        throw startError
      })
      await audit(row.id, { name: row.name, url: row.url, authMode: row.authMode })
      return { ...toConnectorDTO(row), authorizationUrl }
    }
  })

export const updateConnectorFn = createServerFn({ method: 'POST' })
  .validator(connectorUpdateInputSchema)
  .handler(async ({ data }) => {
    log.info('update connector')
    const ctx = await requireAuth()
    assertAnyPermission(ctx, AI_ANY_PERMISSIONS)
    for (const needed of aiPermissionsForAssignments(data.assignments))
      assertPermission(ctx, needed)
    const { updateConnector, toConnectorDTO } =
      await import('@/lib/server/domains/assistant/connectors/connectors.service')
    const { id, ...input } = data
    const row = await updateConnector(
      id as ConnectorId,
      input,
      connectorGuard(new Set(ctx.permissions))
    )
    await recordAuditEvent({
      event: 'assistant.connector.updated',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      target: { type: 'connector', id },
      after: row ? { name: row.name, enabled: row.enabled, assignments: row.assignments } : null,
    })
    return row ? toConnectorDTO(row) : null
  })

export const refreshConnectorFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.info('refresh connector')
    const ctx = await requireAuth()
    assertAnyPermission(ctx, AI_ANY_PERMISSIONS)
    const { toConnectorDTO } =
      await import('@/lib/server/domains/assistant/connectors/connectors.service')
    const { refreshConnector } =
      await import('@/lib/server/domains/assistant/connectors/connectors.health')
    const row = await refreshConnector(
      data.id as ConnectorId,
      connectorGuard(new Set(ctx.permissions))
    )
    await recordAuditEvent({
      event: 'assistant.connector.refreshed',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      target: { type: 'connector', id: data.id },
    })
    return row ? toConnectorDTO(row) : null
  })

export const startConnectorOAuthFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.info('start connector oauth')
    const ctx = await requireAuth()
    assertAnyPermission(ctx, AI_ANY_PERMISSIONS)
    const { startConnectorOAuth } =
      await import('@/lib/server/domains/assistant/connectors/oauth-provider')
    const headers = getRequestHeaders()
    const host = headers.get('x-forwarded-host') ?? headers.get('host') ?? 'localhost'
    const proto = headers.get('x-forwarded-proto') ?? 'https'
    const request = new Request(`${proto}://${host}/oauth/connector/callback`, { headers })
    return startConnectorOAuth(
      data.id as ConnectorId,
      request,
      { principalId: ctx.principal.id },
      connectorGuard(new Set(ctx.permissions))
    )
  })

export const deleteConnectorFn = createServerFn({ method: 'POST' })
  .validator(idSchema)
  .handler(async ({ data }) => {
    log.info('delete connector')
    const ctx = await requireAuth()
    assertAnyPermission(ctx, AI_ANY_PERMISSIONS)
    const { deleteConnector } =
      await import('@/lib/server/domains/assistant/connectors/connectors.health')
    await deleteConnector(data.id as ConnectorId, connectorGuard(new Set(ctx.permissions)))
    await recordAuditEvent({
      event: 'assistant.connector.deleted',
      actor: actorFromAuth(ctx),
      headers: getRequestHeaders(),
      target: { type: 'connector', id: data.id },
    })
    return { id: data.id }
  })
