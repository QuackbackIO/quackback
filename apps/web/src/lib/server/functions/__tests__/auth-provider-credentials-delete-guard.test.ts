/**
 * Lockout guard on credential deletion.
 *
 * `deleteAuthProviderCredentialsFn` removes the credentials and turns the
 * provider off in one transaction, judged by the sign-in method guard under
 * the settings row lock, whether or not the provider reads as on beforehand.
 * A removal refused for being the last method must leave the credentials in
 * place; the real-Postgres proof of that is
 * `auth-provider-credentials-race.db.test.ts`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ConflictError } from '@/lib/shared/errors'

const hoisted = vi.hoisted(() => ({
  mockRemove: vi.fn(),
  mockGuard: vi.fn(),
  mockRecord: vi.fn(async () => {}),
}))

vi.mock('../auth-helpers', () => ({
  requireAuth: vi.fn(async () => ({ principal: { id: 'principal_admin' } })),
}))

vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  savePlatformCredentials: vi.fn(),
  getPlatformCredentials: vi.fn(),
  getConfiguredIntegrationTypes: vi.fn(async () => new Set()),
}))

vi.mock('@/lib/server/auth/auth-providers', () => ({
  getAuthProvider: (id: string) => ({ id, type: 'social', credentialType: `auth_${id}` }),
}))

vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  removeSignInProviderCredentials: hoisted.mockRemove,
}))

vi.mock('@/lib/server/auth/sign-in-method-availability', () => ({
  signInMethodGuard: async () => hoisted.mockGuard,
}))

vi.mock('@/lib/server/audit/admin-change', () => ({ recordAdminChange: hoisted.mockRecord }))

vi.mock('@/lib/server/logger', () => ({
  logger: { child: () => ({ debug: vi.fn(), error: vi.fn() }) },
}))

import { deleteAuthProviderCredentialsFn } from '../auth-provider-credentials'

type Options = {
  assertMerged: (merged: { oauth: Record<string, boolean> }, tx: unknown) => Promise<void>
}

const lockedTx = { locked: true }

/** The removal hands the merged config, with the provider off, to the caller's rule under its lock. */
function removalWithStoredOauth(oauth: Record<string, boolean>) {
  hoisted.mockRemove.mockImplementation(async (input: { providerId: string }, options: Options) => {
    await options.assertMerged({ oauth: { ...oauth, [input.providerId]: false } }, lockedTx)
    return { wasEnabled: oauth[input.providerId] === true }
  })
}

beforeEach(() => {
  vi.resetAllMocks()
})

describe('deleteAuthProviderCredentialsFn: last-method lockout guard', () => {
  it('refuses when the guard refuses, judged on the merged config under the lock', async () => {
    removalWithStoredOauth({ password: false, google: true })
    hoisted.mockGuard.mockRejectedValue(new ConflictError('LAST_SIGN_IN_METHOD', 'last method'))

    await expect(
      deleteAuthProviderCredentialsFn({ data: { credentialType: 'google' } })
    ).rejects.toBeInstanceOf(ConflictError)

    expect(hoisted.mockGuard).toHaveBeenCalledWith({ password: false, google: false }, lockedTx)
    expect(hoisted.mockRecord).not.toHaveBeenCalled()
  })

  it('removes the credentials of the provider asked for and records that it went off', async () => {
    removalWithStoredOauth({ password: true, google: true })

    await deleteAuthProviderCredentialsFn({ data: { credentialType: 'google' } })

    expect(hoisted.mockRemove).toHaveBeenCalledWith(
      { providerId: 'google', credentialType: 'google' },
      expect.anything()
    )
    expect(hoisted.mockRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: { credentialType: 'google', signInMethodDisabled: true },
      })
    )
  })

  it('still judges the removal when the provider reads as off', async () => {
    removalWithStoredOauth({ password: true })

    await deleteAuthProviderCredentialsFn({ data: { credentialType: 'google' } })

    expect(hoisted.mockGuard).toHaveBeenCalledWith({ password: true, google: false }, lockedTx)
    expect(hoisted.mockRecord).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        metadata: { credentialType: 'google', signInMethodDisabled: false },
      })
    )
  })
})
