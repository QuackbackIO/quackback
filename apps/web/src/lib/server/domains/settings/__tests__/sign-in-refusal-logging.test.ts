/**
 * A refusal from a sign-in method write (a 4xx DomainException, such as the
 * last-method guard) is a decision, not a fault: it passes through without an
 * error log. A real failure still logs at error level.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConflictError } from '@/lib/shared/errors'

const hoisted = vi.hoisted(() => ({
  logError: vi.fn(),
  fault: null as unknown,
}))

function fail(): never {
  throw hoisted.fault
}

vi.mock('@/lib/server/logger', () => ({
  logger: {
    child: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: hoisted.logError }),
  },
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: { transaction: async () => fail() },
}))
vi.mock('@/lib/server/config-file/managed-guard', () => ({ assertNotManaged: async () => fail() }))
vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  deletePlatformCredentials: async () => fail(),
  getPlatformCredentials: vi.fn(),
  getConfiguredIntegrationTypes: vi.fn(async () => new Set<string>()),
  hasPlatformCredentials: vi.fn(),
}))
vi.mock('@/lib/server/auth/config-version', () => ({ bumpAuthConfigVersionInTx: vi.fn() }))
vi.mock('@/lib/server/auth', () => ({ resetAuth: vi.fn() }))

const { updateAuthConfig, removeSignInProviderCredentials } = await import('../settings.service')
const { upsertIdentityProvider, deleteIdentityProvider } =
  await import('../identity-providers.service')

const PATHS: Array<[string, () => Promise<unknown>]> = [
  ['updateAuthConfig', () => updateAuthConfig({ twoFactor: { required: false } })],
  [
    'removeSignInProviderCredentials',
    () => removeSignInProviderCredentials({ providerId: 'github', credentialType: 'auth_github' }),
  ],
  [
    'upsertIdentityProvider',
    () =>
      upsertIdentityProvider({
        registrationId: 'okta',
        label: 'Okta',
        clientId: 'client',
        enabled: false,
      }),
  ],
  ['deleteIdentityProvider', () => deleteIdentityProvider('idp_test' as never)],
]

afterEach(() => {
  vi.clearAllMocks()
})

describe.each(PATHS)('%s', (_name, run) => {
  it('passes a refusal on without an error log', async () => {
    const refusal = new ConflictError('LAST_SIGN_IN_METHOD', 'No way in would be left.')
    hoisted.fault = refusal
    await expect(run()).rejects.toBe(refusal)
    expect(hoisted.logError).not.toHaveBeenCalled()
  })

  it('logs a real failure at error level', async () => {
    hoisted.fault = new Error('connection reset')
    await expect(run()).rejects.toMatchObject({ code: 'DATABASE_ERROR' })
    expect(hoisted.logError).toHaveBeenCalledTimes(1)
  })
})
