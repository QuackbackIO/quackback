/**
 * Saving or deleting stored app credentials, for an integration or a sign-in
 * provider, writes one audit row. The row names the fields that were saved
 * and never holds a value from them.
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
  save: vi.fn(),
  del: vi.fn(),
  removeSignInCredentials: vi.fn(),
  guard: vi.fn(),
}))

vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: mocks.requireAuth }))
vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: mocks.record }))
vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  savePlatformCredentials: mocks.save,
  deletePlatformCredentials: mocks.del,
  getPlatformCredentials: vi.fn(),
  arePlatformCredentialsManaged: vi.fn(() => false),
  getConfiguredIntegrationTypes: vi.fn(async () => new Set()),
}))
vi.mock('@/lib/server/domains/settings/tier-enforce', () => ({ assertTierFeature: vi.fn() }))
vi.mock('@/lib/server/content/ssrf-guard', () => ({
  checkUrlSafety: vi.fn(async () => ({ safe: true })),
}))
const FIELDS = [
  { key: 'instanceUrl', label: 'Instance URL', sensitive: false, required: false, url: true },
  { key: 'clientId', label: 'Client ID', sensitive: false },
  { key: 'clientSecret', label: 'Client secret', sensitive: true },
]
vi.mock('@/lib/server/integrations', () => ({
  getIntegration: (type: string) =>
    type === 'gitlab' ? { platformCredentials: FIELDS } : undefined,
}))
vi.mock('@/lib/server/auth/auth-providers', () => ({
  getAuthProvider: (type: string) =>
    type === 'auth_google'
      ? { id: 'google', type: 'social', credentialType: type, platformCredentials: FIELDS }
      : undefined,
}))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  removeSignInProviderCredentials: mocks.removeSignInCredentials,
}))
vi.mock('@/lib/server/auth/sign-in-method-availability', () => ({
  signInMethodGuard: async () => mocks.guard,
}))
vi.mock('@/lib/server/auth/index', () => ({ resetAuth: vi.fn() }))

import { deletePlatformCredentialsFn, savePlatformCredentialsFn } from '../platform-credentials'
import {
  deleteAuthProviderCredentialsFn,
  saveAuthProviderCredentialsFn,
} from '../auth-provider-credentials'

const AUTH = {
  user: { id: 'user_1', email: 'you@example.com' },
  principal: { id: 'principal_1', role: 'admin', type: 'user' },
  permissions: [],
}
const CLIENT_ID = 'CLIENT-ID-VALUE'
const CLIENT_SECRET = 'CLIENT-SECRET-VALUE'
const credentials = {
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  instanceUrl: 'https://git.acme.example',
}

const recorded = () => JSON.stringify(mocks.record.mock.calls)

beforeEach(() => {
  vi.resetAllMocks()
  mocks.requireAuth.mockResolvedValue(AUTH)
  // The removal judges the merged config with the caller's guard under its
  // lock, as the real one does, and reports that the provider was on.
  mocks.removeSignInCredentials.mockImplementation(
    async (
      _input: unknown,
      options?: { assertMerged?: (merged: unknown, tx: unknown) => Promise<void> }
    ) => {
      await options?.assertMerged?.({ oauth: { google: false, github: true } }, {})
      return { wasEnabled: true }
    }
  )
})

describe('integration credential audit rows', () => {
  it('records which fields were saved, never their values', async () => {
    await savePlatformCredentialsFn({ data: { integrationType: 'gitlab', credentials } })

    expect(mocks.save).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'platform_credentials.saved',
      target: { type: 'integration_credentials', id: 'gitlab' },
      metadata: {
        integrationType: 'gitlab',
        fields: ['clientId', 'clientSecret', 'instanceUrl'],
      },
    })
    expect(recorded()).not.toContain(CLIENT_SECRET)
    expect(recorded()).not.toContain(CLIENT_ID)
    expect(recorded()).not.toContain('git.acme.example')
  })

  it('records nothing for a save that is refused', async () => {
    await expect(
      savePlatformCredentialsFn({
        data: {
          integrationType: 'gitlab',
          credentials: { clientId: CLIENT_ID, clientSecret: ' ' },
        },
      })
    ).rejects.toThrow('Client secret is required')
    expect(mocks.save).not.toHaveBeenCalled()
    expect(mocks.record).not.toHaveBeenCalled()
  })

  it('records deleted credentials', async () => {
    await deletePlatformCredentialsFn({ data: { integrationType: 'gitlab' } })
    expect(mocks.del).toHaveBeenCalledWith('gitlab')
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'platform_credentials.deleted',
      target: { type: 'integration_credentials', id: 'gitlab' },
      metadata: { integrationType: 'gitlab' },
    })
  })
})

describe('sign-in provider credential audit rows', () => {
  it('records which fields were saved, never their values', async () => {
    await saveAuthProviderCredentialsFn({ data: { credentialType: 'auth_google', credentials } })

    expect(mocks.save).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'auth_provider.credentials.saved',
      target: { type: 'auth_provider', id: 'google' },
      metadata: {
        credentialType: 'auth_google',
        fields: ['clientId', 'clientSecret', 'instanceUrl'],
      },
    })
    expect(recorded()).not.toContain(CLIENT_SECRET)
    expect(recorded()).not.toContain(CLIENT_ID)
  })

  it('records deleted credentials and that the sign-in method went with them', async () => {
    await deleteAuthProviderCredentialsFn({ data: { credentialType: 'auth_google' } })

    expect(mocks.removeSignInCredentials).toHaveBeenCalledWith(
      { providerId: 'google', credentialType: 'auth_google' },
      expect.anything()
    )
    expect(mocks.record).toHaveBeenCalledTimes(1)
    expect(mocks.record).toHaveBeenCalledWith(AUTH, {
      event: 'auth_provider.credentials.deleted',
      target: { type: 'auth_provider', id: 'google' },
      metadata: { credentialType: 'auth_google', signInMethodDisabled: true },
    })
  })

  it('records nothing when the delete is refused as the last sign-in method', async () => {
    mocks.guard.mockImplementation(() => {
      throw new Error('Cannot disable the last enabled sign-in method.')
    })
    await expect(
      deleteAuthProviderCredentialsFn({ data: { credentialType: 'auth_google' } })
    ).rejects.toThrow('last enabled sign-in method')
    expect(mocks.record).not.toHaveBeenCalled()
  })
})
