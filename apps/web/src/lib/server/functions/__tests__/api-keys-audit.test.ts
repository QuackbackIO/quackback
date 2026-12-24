/**
 * Each API key change writes one audit row: workspace keys, personal keys and
 * the switch that allows new personal keys. A row describes the key and never
 * holds the key itself. A refusal handed back as a value writes nothing.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NotFoundError } from '@/lib/shared/errors'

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
  createApiKey: vi.fn(),
  updateApiKeyName: vi.fn(),
  rotateApiKey: vi.fn(),
  revokeApiKey: vi.fn(),
  getApiKeyById: vi.fn(),
  setWorkspaceKeyRole: vi.fn(),
  getDeveloperConfig: vi.fn(),
  updateDeveloperConfig: vi.fn(),
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: mocks.record }))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({
  createApiKey: mocks.createApiKey,
  updateApiKeyName: mocks.updateApiKeyName,
  rotateApiKey: mocks.rotateApiKey,
  revokeApiKey: mocks.revokeApiKey,
  getApiKeyById: mocks.getApiKeyById,
  setWorkspaceKeyRole: mocks.setWorkspaceKeyRole,
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getDeveloperConfig: mocks.getDeveloperConfig,
  updateDeveloperConfig: mocks.updateDeveloperConfig,
}))

import {
  createApiKeyFn,
  revokeApiKeyFn,
  rotateApiKeyFn,
  setWorkspaceKeyRoleFn,
  updateApiKeyFn,
} from '../api-keys'
import {
  createMyApiKeyFn,
  renameMyApiKeyFn,
  revokeMyApiKeyFn,
  rotateMyApiKeyFn,
} from '../personal-api-keys'
import { setPersonalKeyPolicyFn } from '../personal-key-policy'

const AUTH = {
  user: { id: 'user_1', email: 'you@example.com' },
  principal: { id: 'principal_1', role: 'admin', type: 'user' },
  permissions: [],
}
const PLAIN_KEY = 'qb_PLAINTEXT-KEY-VALUE'
const key = (kind: 'workspace' | 'personal') => ({
  id: 'api_key_1',
  name: 'Deploy bot',
  kind,
  keyPrefix: 'qb_1a2b',
  createdById: 'principal_1',
  principalId: 'principal_2',
  lastUsedAt: null,
  expiresAt: new Date('2027-01-01T00:00:00.000Z'),
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  revokedAt: null,
  scopes: ['read:feedback'],
})
const view = (kind: 'workspace' | 'personal') => ({
  name: 'Deploy bot',
  kind,
  keyPrefix: 'qb_1a2b',
  scopes: ['read:feedback'],
  expiresAt: '2027-01-01T00:00:00.000Z',
})
const target = { type: 'api_key', id: 'api_key_1' }

const recorded = () => JSON.stringify(mocks.record.mock.calls)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAuth.mockResolvedValue(AUTH)
  mocks.getDeveloperConfig.mockResolvedValue({ personalApiKeysEnabled: true })
})

describe('workspace API key audit rows', () => {
  beforeEach(() => {
    mocks.createApiKey.mockResolvedValue({ apiKey: key('workspace'), plainTextKey: PLAIN_KEY })
    mocks.rotateApiKey.mockResolvedValue({ apiKey: key('workspace'), plainTextKey: PLAIN_KEY })
    mocks.updateApiKeyName.mockResolvedValue(key('workspace'))
    mocks.getApiKeyById.mockResolvedValue(key('workspace'))
    mocks.setWorkspaceKeyRole.mockResolvedValue(key('workspace'))
  })

  it('records a created key with its role, without the key', async () => {
    const result = await createApiKeyFn({
      data: { name: 'Deploy bot', roleId: 'role_1', scopes: ['read:feedback'] },
    })

    expect(result).toMatchObject({ ok: true, plainTextKey: PLAIN_KEY })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'api_key.created',
      target,
      after: { ...view('workspace'), roleId: 'role_1' },
      metadata: { kind: 'workspace' },
    })
    expect(recorded()).not.toContain(PLAIN_KEY)
  })

  it('records a rename', async () => {
    await updateApiKeyFn({ data: { id: 'api_key_1', name: 'Deploy bot' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'api_key.updated',
      target,
      after: view('workspace'),
      metadata: { kind: 'workspace', changed: ['name'] },
    })
  })

  it('records a rotation without the new key', async () => {
    await rotateApiKeyFn({ data: { id: 'api_key_1' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'api_key.rotated',
      target,
      after: view('workspace'),
      metadata: { kind: 'workspace' },
    })
    expect(recorded()).not.toContain(PLAIN_KEY)
  })

  it('records a revoke with the key that was revoked', async () => {
    await revokeApiKeyFn({ data: { id: 'api_key_1' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'api_key.revoked',
      target,
      before: view('workspace'),
      metadata: { kind: 'workspace' },
    })
  })

  it('still revokes and records when the key cannot be read first', async () => {
    mocks.getApiKeyById.mockRejectedValue(new Error('read failed'))
    await expect(revokeApiKeyFn({ data: { id: 'api_key_1' } })).resolves.toMatchObject({ ok: true })
    expect(mocks.revokeApiKey).toHaveBeenCalledWith('api_key_1')
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'api_key.revoked',
      target,
      metadata: { kind: 'workspace' },
    })
  })

  it('records a role change with the new role', async () => {
    await setWorkspaceKeyRoleFn({ data: { id: 'api_key_1', roleId: 'role_2' } })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'api_key.role_changed',
      target,
      after: { ...view('workspace'), roleId: 'role_2' },
      metadata: { kind: 'workspace' },
    })
  })

  it('records nothing for a refusal handed back as a value', async () => {
    const gone = new NotFoundError('API_KEY_NOT_FOUND', 'API key not found or already revoked')
    mocks.createApiKey.mockRejectedValue(gone)
    mocks.updateApiKeyName.mockRejectedValue(gone)
    mocks.rotateApiKey.mockRejectedValue(gone)
    mocks.revokeApiKey.mockRejectedValue(gone)
    mocks.setWorkspaceKeyRole.mockRejectedValue(gone)

    const results = [
      await createApiKeyFn({
        data: { name: 'Deploy bot', roleId: 'role_1', scopes: ['read:feedback'] },
      }),
      await updateApiKeyFn({ data: { id: 'api_key_1', name: 'Deploy bot' } }),
      await rotateApiKeyFn({ data: { id: 'api_key_1' } }),
      await revokeApiKeyFn({ data: { id: 'api_key_1' } }),
      await setWorkspaceKeyRoleFn({ data: { id: 'api_key_1', roleId: 'role_2' } }),
    ]
    for (const result of results) expect(result).toMatchObject({ ok: false, code: 'NOT_FOUND' })
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe('personal API key audit rows', () => {
  beforeEach(() => {
    mocks.createApiKey.mockResolvedValue({ apiKey: key('personal'), plainTextKey: PLAIN_KEY })
    mocks.rotateApiKey.mockResolvedValue({ apiKey: key('personal'), plainTextKey: PLAIN_KEY })
    mocks.updateApiKeyName.mockResolvedValue(key('personal'))
    mocks.getApiKeyById.mockResolvedValue(key('personal'))
  })

  it('records a created personal key, without the key', async () => {
    await createMyApiKeyFn({
      data: { name: 'Deploy bot', scopes: ['read:feedback'], expiry: '90d' },
    })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'api_key.created',
      target,
      after: view('personal'),
      metadata: { kind: 'personal' },
    })
    expect(recorded()).not.toContain(PLAIN_KEY)
  })

  it('records a rename, a rotation and a revoke', async () => {
    await renameMyApiKeyFn({ data: { id: 'api_key_1', name: 'Deploy bot' } })
    await rotateMyApiKeyFn({ data: { id: 'api_key_1' } })
    await revokeMyApiKeyFn({ data: { id: 'api_key_1' } })

    expect(mocks.record.mock.calls.map(([, change]) => change)).toEqual([
      {
        event: 'api_key.updated',
        target,
        after: view('personal'),
        metadata: { kind: 'personal', changed: ['name'] },
      },
      { event: 'api_key.rotated', target, after: view('personal'), metadata: { kind: 'personal' } },
      {
        event: 'api_key.revoked',
        target,
        before: view('personal'),
        metadata: { kind: 'personal' },
      },
    ])
    expect(recorded()).not.toContain(PLAIN_KEY)
  })

  it('records nothing when new personal keys are turned off', async () => {
    mocks.getDeveloperConfig.mockResolvedValue({ personalApiKeysEnabled: false })
    const result = await createMyApiKeyFn({
      data: { name: 'Deploy bot', scopes: ['read:feedback'], expiry: '90d' },
    })
    expect(result).toMatchObject({ ok: false, code: 'POLICY_OFF' })
    expect(mocks.createApiKey).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })
})

describe('personal key policy audit row', () => {
  it('records the switch with its new value', async () => {
    await setPersonalKeyPolicyFn({ data: { enabled: false } })
    expect(mocks.updateDeveloperConfig).toHaveBeenCalledWith({ personalApiKeysEnabled: false })
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'api_key.personal_policy.changed',
      target: { type: 'settings' },
      after: { personalApiKeysEnabled: false },
    })
  })

  it('records nothing when the save fails', async () => {
    mocks.updateDeveloperConfig.mockRejectedValue(new Error('write failed'))
    await expect(setPersonalKeyPolicyFn({ data: { enabled: true } })).rejects.toThrow(
      'write failed'
    )
    expect(mocks.record).not.toHaveBeenCalled()
  })
})
