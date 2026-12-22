/**
 * Integration changes made from the admin app write audit rows: settings,
 * disconnects and the notification destinations under an integration. Config
 * values and a destination addressed by its delivery URL can hold tokens, so
 * a row keeps config keys and a URL's host only.
 */
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import { createId } from '@quackback/ids'
import { changeCustomerFieldsFn } from '../customer-fields'
import { customerFieldPermissions, fieldDefaults } from '@/lib/shared/customer-fields'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    let _schema: { parse: (v: unknown) => unknown } | null = null
    let _handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data: unknown }) => {
      if (!_handler) throw new Error('handler not registered')
      return _handler({ data: _schema ? _schema.parse(args?.data) : args?.data })
    }
    fn.validator = (schema: { parse: (v: unknown) => unknown }) => {
      _schema = schema
      return fn
    }
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      _handler = h
      return fn
    }
    return fn
  },
}))

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  record: vi.fn(),
  read: vi.fn(),
  write: vi.fn(),
  validateDestination: vi.fn(),
  configure: vi.fn(),
  queue: vi.fn(),
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: mocks.record }))
vi.mock('@/lib/server/db', async (original) => {
  const chain = () => {
    const step: Record<string, unknown> = {}
    for (const name of ['set', 'values']) step[name] = () => step
    for (const name of ['where', 'onConflictDoUpdate']) step[name] = mocks.write
    return step
  }
  const handle = {
    query: { integrations: { findFirst: mocks.read } },
    execute: vi.fn(),
    update: chain,
    insert: chain,
    delete: chain,
  }
  return {
    ...(await original<typeof import('@/lib/server/db')>()),
    db: { ...handle, transaction: async (fn: (tx: unknown) => unknown) => fn(handle) },
  }
})
vi.mock('@/lib/server/integrations/sync/customer-fields', () => ({
  configureCustomerFields: mocks.configure,
  queueCustomerFields: mocks.queue,
}))
vi.mock('@/lib/server/integrations', () => ({ getIntegration: () => undefined }))
vi.mock('@/lib/server/integrations/encryption', () => ({ decryptSecrets: vi.fn() }))
vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  getPlatformCredentials: vi.fn(),
}))
vi.mock('@/lib/server/integrations/install-registry', () => ({ unregisterInstall: vi.fn() }))
vi.mock('@/lib/server/integrations/destination', () => ({
  validateIntegrationDestination: mocks.validateDestination,
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.cache', () => ({
  invalidatePlanLimits: vi.fn(),
}))
vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { INTEGRATION_MAPPINGS: 'mappings' },
}))

import {
  addNotificationChannelFn,
  deleteIntegrationFn,
  removeNotificationChannelFn,
  updateIntegrationFn,
  updateNotificationChannelFn,
} from '../integrations'

const AUTH = {
  user: { id: 'user_1', email: 'you@example.com' },
  principal: { id: 'principal_1', role: 'admin', type: 'user' },
  permissions: ALL_PERMISSIONS,
}
const STORED_TOKEN = 'STORED-ACCESS-TOKEN'
const CONFIG_TOKEN = 'CONFIG-VALUE-TOKEN'
const URL_TOKEN = 'DELIVERY-URL-TOKEN'
const DELIVERY_URL = `https://hooks.acme.example/catch/${URL_TOKEN}`
const row = {
  id: 'integration_1',
  integrationType: 'slack',
  secrets: STORED_TOKEN,
  config: { workspaceId: 'T1' },
  connectedAt: new Date(100_000),
}
const target = { type: 'integration', id: 'integration_1' }

const recorded = () => JSON.stringify(mocks.record.mock.calls)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAuth.mockResolvedValue(AUTH)
  mocks.read.mockResolvedValue(row)
})

describe('integration audit rows', () => {
  it.each([
    'labelToPost',
    'webhookSecret',
    'externalWebhookId',
    'statusRules',
    'statusMappings',
    'pushStatusMappings',
    'statusSyncEnabled',
  ])('prevents bypassing webhook and sync validation through a general %s patch', async (key) => {
    await expect(
      updateIntegrationFn({ data: { id: 'integration_1', config: { [key]: {} } } })
    ).rejects.toThrow()
    expect(mocks.write).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('requires access to people and companies for both saving and manual sync', async () => {
    const integrationId = createId('integration')
    const input = fieldDefaults('stripe')
    for (const missing of customerFieldPermissions) {
      mocks.requireAuth.mockResolvedValue({
        ...AUTH,
        permissions: customerFieldPermissions.filter((p) => p !== missing),
      })
      expect(await changeCustomerFieldsFn({ data: { integrationId, input } })).toEqual({
        ok: false,
        reason: 'permission',
      })
      expect(await changeCustomerFieldsFn({ data: { integrationId } })).toEqual({
        ok: false,
        reason: 'permission',
      })
    }
    expect(mocks.configure).not.toHaveBeenCalled()
    expect(mocks.queue).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('audits a saved customer mapping without logging any source or target field names', async () => {
    const integrationId = createId('integration')
    const input = fieldDefaults('stripe')
    mocks.requireAuth.mockResolvedValue({ ...AUTH, permissions: customerFieldPermissions })
    mocks.configure.mockResolvedValue({ ok: true })
    expect(await changeCustomerFieldsFn({ data: { integrationId, input } })).toEqual({ ok: true })
    expect(mocks.configure).toHaveBeenCalledWith(integrationId, input)
    expect(recorded()).toContain('fieldSync')
    expect(recorded()).not.toContain('stripe_id')
  })

  it('cannot use generic settings to inject customer mappings or job state', async () => {
    await expect(
      updateIntegrationFn({
        // @ts-expect-error Exercise a caller that bypasses the typed client.
        data: { id: 'integration_1', config: { fieldSync: { matchBy: 'email', fields: [] } } },
      })
    ).rejects.toThrow()
    expect(mocks.write).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records an update by the fields and config keys it set, never config values', async () => {
    await updateIntegrationFn({
      data: {
        id: 'integration_1',
        enabled: false,
        config: { channelId: CONFIG_TOKEN, teamId: 'one' },
      },
    })

    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'integration.updated',
      target,
      metadata: {
        integrationType: 'slack',
        changed: ['config', 'enabled'],
        enabled: false,
        configKeys: ['channelId', 'teamId'],
      },
    })
    expect(recorded()).not.toContain(CONFIG_TOKEN)
    expect(recorded()).not.toContain(URL_TOKEN)
    expect(recorded()).not.toContain(STORED_TOKEN)
  })

  it('rejects provider secrets and delegated status fields in general dashboard updates', async () => {
    for (const config of [
      { webhookUrl: DELIVERY_URL },
      { apiToken: CONFIG_TOKEN },
      { statusSyncEnabled: true },
      { statusMappings: {} },
      { webhookSecret: CONFIG_TOKEN },
    ]) {
      await expect(updateIntegrationFn({ data: { id: row.id, config } as never })).rejects.toThrow()
    }
    expect(mocks.write).not.toHaveBeenCalled()
  })
  it('refuses to resume a paused connection or point it elsewhere without all ticket grants', async () => {
    mocks.requireAuth.mockResolvedValue({ ...AUTH, permissions: ['integration.manage'] })
    mocks.read.mockResolvedValue({ ...row, config: { statusSyncEnabled: true } })
    await expect(updateIntegrationFn({ data: { id: row.id, enabled: true } })).rejects.toThrow(
      'Status sync'
    )
    await expect(
      updateIntegrationFn({ data: { id: row.id, config: { channelId: 'C1' } } })
    ).rejects.toThrow('Status sync')
    mocks.read.mockResolvedValue({
      ...row,
      eventMappings: [{ enabled: true, eventType: 'message.created', targetKey: 'C1' }],
    })
    await expect(
      updateNotificationChannelFn({
        data: {
          integrationId: row.id,
          channelId: 'C1',
          events: [{ eventType: 'post.created', enabled: true }],
        },
      })
    ).rejects.toThrow('permission')
    expect(mocks.write).not.toHaveBeenCalled()
  })
  it('records a disconnect with the integration type', async () => {
    await deleteIntegrationFn({ data: { id: 'integration_1' } })

    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'integration.disconnected',
      target,
      metadata: { integrationType: 'slack' },
    })
    expect(recorded()).not.toContain(STORED_TOKEN)
  })

  it('records nothing for an integration that does not exist', async () => {
    mocks.read.mockResolvedValue(undefined)
    await expect(
      updateIntegrationFn({ data: { id: 'integration_1', enabled: true } })
    ).rejects.toThrow('Integration not found')
    await expect(deleteIntegrationFn({ data: { id: 'integration_1' } })).rejects.toThrow(
      'Integration not found'
    )
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records nothing when the write fails', async () => {
    mocks.write.mockRejectedValue(new Error('write failed'))
    await expect(
      updateIntegrationFn({ data: { id: 'integration_1', enabled: true } })
    ).rejects.toThrow('write failed')
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe('notification destination audit rows', () => {
  it('checks the saved or requested event grants before adding or resuming deliveries', async () => {
    mocks.requireAuth.mockResolvedValue({ ...AUTH, permissions: ['integration.manage'] })
    mocks.read.mockResolvedValue({
      ...row,
      eventMappings: [{ enabled: true, eventType: 'message.created', targetKey: 'C1' }],
    })
    await expect(updateIntegrationFn({ data: { id: row.id, enabled: true } })).rejects.toThrow(
      'permission'
    )
    await expect(
      addNotificationChannelFn({
        data: { integrationId: row.id, channelId: 'C1', events: ['post.created'] },
      })
    ).rejects.toThrow('permission')
    await expect(
      addNotificationChannelFn({
        data: { integrationId: row.id, channelId: 'C2', events: ['message.created'] },
      })
    ).rejects.toThrow('permission')
    expect(mocks.write).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })
  it('records an added destination with its events', async () => {
    await addNotificationChannelFn({
      data: { integrationId: 'integration_1', channelId: 'C012345', events: ['post.created'] },
    })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'integration.channel.added',
      target,
      metadata: { destination: 'C012345', events: ['post.created'], boardIds: null },
    })
  })

  it('records a destination addressed by a delivery URL by its host only', async () => {
    await addNotificationChannelFn({
      data: { integrationId: 'integration_1', channelId: DELIVERY_URL, events: ['post.created'] },
    })
    await updateNotificationChannelFn({
      data: {
        integrationId: 'integration_1',
        channelId: DELIVERY_URL,
        events: [{ eventType: 'post.created', enabled: false }],
        boardIds: ['board_1'],
      },
    })
    await removeNotificationChannelFn({
      data: { integrationId: 'integration_1', channelId: DELIVERY_URL },
    })

    expect(mocks.record.mock.calls.map(([, change]) => change)).toEqual([
      {
        event: 'integration.channel.added',
        target,
        metadata: {
          destination: 'hooks.acme.example',
          events: ['post.created'],
          boardIds: null,
        },
      },
      {
        event: 'integration.channel.updated',
        target,
        metadata: {
          destination: 'hooks.acme.example',
          events: [{ eventType: 'post.created', enabled: false }],
          boardIds: ['board_1'],
        },
      },
      {
        event: 'integration.channel.removed',
        target,
        metadata: { destination: 'hooks.acme.example' },
      },
    ])
    expect(recorded()).not.toContain(URL_TOKEN)
  })

  it('records nothing for a destination the integration refuses', async () => {
    mocks.validateDestination.mockRejectedValue(new Error('not a destination'))
    await expect(
      addNotificationChannelFn({
        data: { integrationId: 'integration_1', channelId: 'C012345', events: ['post.created'] },
      })
    ).rejects.toThrow('not a destination')
    expect(mocks.record).not.toHaveBeenCalled()
  })
})
