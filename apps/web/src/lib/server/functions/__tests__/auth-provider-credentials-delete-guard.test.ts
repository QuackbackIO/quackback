/**
 * Lockout guard on credential deletion.
 *
 * `deleteAuthProviderCredentialsFn` turns the provider off through the
 * auth-config save, judged by the sign-in method guard on the config under the
 * settings row lock, and deletes the credentials only after that save succeeds.
 * A removal refused for being the last method must leave them in place.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ConflictError } from '@/lib/shared/errors'

const hoisted = vi.hoisted(() => ({
  mockDeletePlatformCredentials: vi.fn(async () => undefined),
  mockGetAuthConfig: vi.fn(),
  mockUpdateAuthConfig: vi.fn(),
  mockGuard: vi.fn(),
  mockResetAuth: vi.fn(),
}))

vi.mock('../auth-helpers', () => ({
  requireAuth: vi.fn(async () => ({ principal: { id: 'principal_admin' } })),
}))

vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  savePlatformCredentials: vi.fn(),
  deletePlatformCredentials: hoisted.mockDeletePlatformCredentials,
  getPlatformCredentials: vi.fn(),
  getConfiguredIntegrationTypes: vi.fn(async () => new Set()),
}))

vi.mock('@/lib/server/auth/auth-providers', () => ({
  getAuthProvider: (id: string) => ({ id, type: 'social', credentialType: `auth_${id}` }),
}))

vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getAuthConfig: hoisted.mockGetAuthConfig,
  updateAuthConfig: hoisted.mockUpdateAuthConfig,
}))

vi.mock('@/lib/server/auth/sign-in-method-availability', () => ({
  signInMethodGuard: async () => hoisted.mockGuard,
}))

vi.mock('@/lib/server/auth/index', () => ({ resetAuth: hoisted.mockResetAuth }))

vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: vi.fn(async () => {}) }))

vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => ({ debug: vi.fn(), error: vi.fn() }) },
}))

import { deleteAuthProviderCredentialsFn } from '../auth-provider-credentials'

type Options = { assertMerged: (merged: { oauth: Record<string, boolean> }) => void }

beforeEach(() => {
  vi.resetAllMocks()
  // The save hands the merged config to the caller's rule, as the real one does.
  hoisted.mockUpdateAuthConfig.mockImplementation(
    async (input: { oauth: Record<string, boolean> }, options: Options) => {
      options.assertMerged({ oauth: { password: false, ...input.oauth } })
    }
  )
})

describe('deleteAuthProviderCredentialsFn: last-method lockout guard', () => {
  it('keeps the credentials when the save is refused for the only working method', async () => {
    hoisted.mockGetAuthConfig.mockResolvedValue({ oauth: { google: true } })
    hoisted.mockGuard.mockImplementation(() => {
      throw new ConflictError('LAST_SIGN_IN_METHOD', 'last method')
    })

    await expect(
      deleteAuthProviderCredentialsFn({ data: { credentialType: 'google' } })
    ).rejects.toBeInstanceOf(ConflictError)

    expect(hoisted.mockDeletePlatformCredentials).not.toHaveBeenCalled()
    // The guard judged the merged oauth map with the provider off.
    expect(hoisted.mockGuard).toHaveBeenCalledWith({ password: false, google: false })
  })

  it('turns the method off, then deletes, when another working method remains', async () => {
    hoisted.mockGetAuthConfig.mockResolvedValue({ oauth: { google: true, password: true } })
    const order: string[] = []
    hoisted.mockUpdateAuthConfig.mockImplementation(async () => {
      order.push('disable')
    })
    hoisted.mockDeletePlatformCredentials.mockImplementation(async () => {
      order.push('delete')
    })

    await deleteAuthProviderCredentialsFn({ data: { credentialType: 'google' } })

    expect(order).toEqual(['disable', 'delete'])
    expect(hoisted.mockUpdateAuthConfig.mock.calls[0]?.[0]).toEqual({ oauth: { google: false } })
    expect(hoisted.mockDeletePlatformCredentials).toHaveBeenCalledWith('google')
  })

  it('skips the save for a provider that is not enabled (removing it cannot lock out)', async () => {
    hoisted.mockGetAuthConfig.mockResolvedValue({ oauth: { password: true } }) // google absent/off

    await deleteAuthProviderCredentialsFn({ data: { credentialType: 'google' } })

    expect(hoisted.mockUpdateAuthConfig).not.toHaveBeenCalled()
    expect(hoisted.mockDeletePlatformCredentials).toHaveBeenCalledWith('google')
  })
})
