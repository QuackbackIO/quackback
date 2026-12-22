/**
 * Turning the GitHub inbox channel on or off is an integration setting, so it
 * writes an integration.updated audit row. A refused switch writes nothing.
 * So does turning one repository's inbox on or off.
 */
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
  ensure: vi.fn(),
  disable: vi.fn(),
  denied: vi.fn(),
  optIn: vi.fn(),
  select: vi.fn(),
  updateConfig: vi.fn(),
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: mocks.record }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: {
    query: { integrations: { findFirst: mocks.read } },
    select: () => ({
      from: () => ({ innerJoin: () => ({ where: () => ({ limit: mocks.select }) }) }),
    }),
  },
}))
vi.mock('@/lib/server/domains/channel-accounts/github-connection', () => ({
  ensureGitHubConnectionAccount: mocks.ensure,
  disableGitHubConnectionAccount: mocks.disable,
  syncGitHubWebhookEvents: vi.fn(),
  githubInboxEnableDeniedReason: mocks.denied,
  optInDefaultGitHubRepository: mocks.optIn,
}))
vi.mock('@/lib/server/integrations/connection-destinations', () => ({ ensureDestinations: vi.fn() }))
vi.mock('@/lib/server/integrations/destination-admin', () => ({
  updateDestinationConfig: mocks.updateConfig,
}))
vi.mock('@/lib/server/integrations/token-refresh', () => ({
  getValidAccessToken: vi.fn(async () => 'ACCESS-TOKEN-VALUE'),
}))

import { setGitHubInboxEnabledFn, setGitHubRepositoryInboxFn } from '../functions'

const AUTH = {
  user: { id: 'user_1', email: 'you@example.com' },
  principal: { id: 'principal_1', role: 'admin', type: 'user' },
  permissions: [],
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAuth.mockResolvedValue(AUTH)
  mocks.read.mockResolvedValue({ id: 'integration_1', status: 'active', secrets: 'sealed' })
  mocks.denied.mockReturnValue(null)
})

describe('setGitHubInboxEnabledFn audit row', () => {
  it.each([true, false])('records the switch set to %s', async (enabled) => {
    await setGitHubInboxEnabledFn({ data: { enabled } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'integration.updated',
      target: { type: 'integration', id: 'integration_1' },
      metadata: { integrationType: 'github', changed: ['inboxEnabled'], inboxEnabled: enabled },
    })
    expect(JSON.stringify(mocks.record.mock.calls)).not.toContain('ACCESS-TOKEN-VALUE')
  })

  it('records nothing when the inbox cannot be turned on', async () => {
    mocks.denied.mockReturnValue('Reconnect GitHub first.')
    await expect(setGitHubInboxEnabledFn({ data: { enabled: true } })).rejects.toThrow(
      'Reconnect GitHub first.'
    )
    expect(mocks.ensure).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe('setGitHubRepositoryInboxFn audit row', () => {
  it.each(['off', 'conversations'] as const)('records one repository set to %s', async (mode) => {
    mocks.select.mockResolvedValue([{ integrationType: 'github' }])
    mocks.updateConfig.mockResolvedValue({
      id: 'destination_1',
      integrationId: 'integration_1',
      externalId: 'acme/api',
    })
    await setGitHubRepositoryInboxFn({
      data: { destinationId: 'destination_1', inboundMode: mode },
    })
    expect(mocks.updateConfig).toHaveBeenCalledWith('destination_1', {
      inboundMode: mode,
    })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'integration.updated',
      target: { type: 'integration', id: 'integration_1' },
      metadata: {
        integrationType: 'github',
        destinationId: 'destination_1',
        externalId: 'acme/api',
        changed: ['inboundMode'],
        inboundMode: mode,
      },
    })
  })

  it('names the ticket scope when one comes with the mode', async () => {
    mocks.select.mockResolvedValue([{ integrationType: 'github' }])
    mocks.updateConfig.mockResolvedValue({
      id: 'destination_1',
      integrationId: 'integration_1',
      externalId: 'acme/api',
    })
    const ticketScope = { teamId: 'team_1', ticketTypeId: null }
    await setGitHubRepositoryInboxFn({
      data: { destinationId: 'destination_1', inboundMode: 'tickets', ticketScope },
    })
    expect(mocks.updateConfig).toHaveBeenCalledWith('destination_1', {
      inboundMode: 'tickets',
      ticketScope,
    })
    expect(mocks.record.mock.calls[0][1].metadata).toMatchObject({
      changed: ['inboundMode', 'ticketScope'],
      inboundMode: 'tickets',
    })
  })

  it('records nothing for a repository that is not GitHub', async () => {
    mocks.select.mockResolvedValue([{ integrationType: 'gitlab' }])
    await expect(
      setGitHubRepositoryInboxFn({
        data: { destinationId: 'destination_1', inboundMode: 'conversations' },
      })
    ).rejects.toThrow('Repository not found')
    expect(mocks.updateConfig).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })
})
