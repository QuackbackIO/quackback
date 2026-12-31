import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  listOperations,
  inspectOperation,
  verifyReference,
  recoverOperation,
} from '../integration-sync'
import { enableSync, disableSync, syncDetails } from '../status-sync'
import { personalContext } from './personal-context'

const calls = vi.hoisted(() => ({
  listSyncHistory: vi.fn(),
  inspectSyncOperation: vi.fn(),
  verifySyncReference: vi.fn(),
  actOnSync: vi.fn(),
  syncInstallation: vi.fn(),
  switchSync: vi.fn(),
  audit: vi.fn(),
}))
vi.mock('@/lib/server/integrations/sync/history', () => calls)
vi.mock('@/lib/server/integrations/status-sync', () => ({
  ...calls,
  usableMaps: () => ({ statusMappings: {} }),
}))
vi.mock('@/lib/server/audit/log', () => ({ recordAuditEvent: calls.audit }))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({ assertTierFeature: vi.fn() }))
vi.mock('@/lib/server/config', async (original) => {
  const actual = await original<typeof import('@/lib/server/config')>()
  return {
    ...actual,
    config: new Proxy(actual.config, {
      get: (t, k) =>
        k === 'isPooledTenancy'
          ? false
          : k === 'secretKey'
            ? 'synthetic-configuration-for-api-tests-123456789'
            : Reflect.get(t, k),
    }),
  }
})
const reader = personalContext(
  ['read:feedback', 'read:settings', 'read:access'],
  PERMISSIONS.INTEGRATION_MANAGE
)
const manager = personalContext(
  ['write:feedback', 'write:settings', 'write:access'],
  PERMISSIONS.INTEGRATION_MANAGE
)
const id = crypto.randomUUID()
const marker = 'synthetic-provider-private-value'
const remoteUrl = 'https://example.test/' + marker
const item = { id, remoteUrl, sourceTitle: 'Example', version: 3, actions: ['retry'] }
const nextCursor = { at: '2026-01-01T00:00:00.000Z', id }
function page(provider = 'github', filter = 'all', cursor?: string | null) {
  const url = new URL('https://example.test/api/v1/integrations/sync')
  url.searchParams.set('provider', provider)
  url.searchParams.set('filter', filter)
  if (cursor) url.searchParams.set('cursor', cursor)
  return url
}
beforeEach(() => vi.resetAllMocks())

describe('integration history responses', () => {
  it('continues on the same provider and filter and omits unavailable sources and provider URLs', async () => {
    calls.listSyncHistory
      .mockResolvedValueOnce({
        available: true,
        items: [item, { ...item, id: crypto.randomUUID(), sourceTitle: null }],
        nextCursor,
      })
      .mockResolvedValueOnce({ available: true, items: [item], nextCursor: null })
    const first = await listOperations(reader, page())
    expect(first.data).toEqual([{ id, sourceTitle: 'Example', revision: 3, actions: [] }])
    expect(first.pagination).toEqual({ hasMore: true, cursor: expect.any(String) })
    expect(JSON.stringify(first)).not.toContain(marker)
    const last = await listOperations(manager, page('github', 'all', first.pagination.cursor))
    expect(calls.listSyncHistory).toHaveBeenLastCalledWith(
      { provider: 'github', filter: 'all', cursor: nextCursor },
      expect.objectContaining({ scopePrincipalId: manager.scopePrincipalId })
    )
    expect(last.data).toEqual([{ id, sourceTitle: 'Example', revision: 3, actions: ['retry'] }])
    expect(last.pagination).toEqual({ hasMore: false, cursor: null })
  })
  it.each([
    ['github', 'attention'],
    ['linear', 'all'],
  ])('rejects a page cursor after switching to %s / %s', async (provider, filter) => {
    calls.listSyncHistory.mockResolvedValue({ available: true, items: [], nextCursor })
    const { pagination } = await listOperations(reader, page())
    await expect(
      listOperations(reader, page(provider, filter, pagination.cursor))
    ).rejects.toMatchObject({ code: 'INVALID_CURSOR' })
    expect(calls.listSyncHistory).toHaveBeenCalledOnce()
  })
  it('returns only display fields from inspection and verification', async () => {
    calls.inspectSyncOperation.mockResolvedValue({
      item,
      preview: 'preview',
      remote: { title: 'Title', content: 'Body', url: remoteUrl },
      attempts: [{ number: 2, errorCode: marker }],
    })
    const detail = await inspectOperation(reader, id)
    expect(detail).toEqual({
      item: { id, sourceTitle: 'Example', revision: 3, actions: [] },
      preview: 'preview',
      remote: { title: 'Title', content: 'Body' },
      attempts: [{ number: 2 }],
    })
    calls.verifySyncReference.mockResolvedValue({ externalId: 'item-1', externalUrl: remoteUrl })
    expect(await verifyReference(manager, id, { reference: 'item-1' })).toEqual({
      externalId: 'item-1',
    })
  })
  it('preserves the action identifier and revision during recovery', async () => {
    const request = { actionId: crypto.randomUUID(), action: 'retry' as const }
    await recoverOperation(manager, id, { ...request, revision: 3 })
    expect(calls.actOnSync).toHaveBeenCalledWith(
      { ...request, version: 3, id },
      expect.objectContaining({ scopePrincipalId: manager.scopePrincipalId })
    )
  })
  it('reports an unavailable integration separately from an empty page', async () => {
    calls.listSyncHistory.mockResolvedValue({ available: false })
    await expect(listOperations(reader, page())).rejects.toMatchObject({ code: 'SYNC_UNAVAILABLE' })
  })
})

describe('manual registration', () => {
  it.each([true, false])(
    'returns the setup secret only for a manual enablement (manual=%s)',
    async (isManual) => {
      const integrationId = createId('integration')
      const connection = { revision: 'a'.repeat(64) }
      calls.switchSync
        .mockResolvedValueOnce({ isManual, callbackUrl: remoteUrl, manualSecret: marker })
        .mockResolvedValueOnce({ cleanupRequired: false })
      calls.syncInstallation.mockResolvedValue({
        row: {
          id: integrationId,
          integrationType: 'github',
          updatedAt: new Date(),
          connectedAt: null,
          config: { statusSyncEnabled: true, webhookSecret: marker },
        },
        definition: { webhookRegistration: isManual ? 'manual' : {} },
      })
      const response = await enableSync(manager, integrationId, connection, new Headers())
      expect(response).toEqual({
        id: integrationId,
        enabled: true,
        manual: isManual,
        ...(isManual ? { webhookSecret: marker, callbackUrl: remoteUrl } : {}),
      })
      const detail = await syncDetails(integrationId)
      expect(detail).toMatchObject({
        enabled: true,
        registration: isManual ? 'manual' : 'automatic',
      })
      const disabled = await disableSync(manager, integrationId, connection, new Headers())
      expect(disabled).toEqual({ id: integrationId, enabled: false, cleanupRequired: false })
      expect(calls.audit).toHaveBeenCalledTimes(2)
      expect(JSON.stringify([detail, disabled, calls.audit.mock.calls])).not.toContain(marker)
    }
  )
})
