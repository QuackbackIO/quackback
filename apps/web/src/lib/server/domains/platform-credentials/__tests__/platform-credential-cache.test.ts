/**
 * Platform credential cache invalidation tests.
 *
 * Verifies that savePlatformCredentials and deletePlatformCredentials
 * invalidate the WORKSPACE_SETTINGS cache key.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PrincipalId } from '@quackback/ids'

// --- Cache mocks ---
const mockCacheDel = vi.fn()

const mockCacheGet = vi.fn()
const mockCacheSet = vi.fn()

vi.mock('@/lib/server/cache', () => ({
  cacheDel: (...args: unknown[]) => mockCacheDel(...args),
  cacheGet: (...args: unknown[]) => mockCacheGet(...args),
  cacheSet: (...args: unknown[]) => mockCacheSet(...args),
  CACHE_KEYS: {
    WORKSPACE_SETTINGS: 'settings:workspace',
    PLATFORM_INTEGRATION_TYPES: 'platform-cred:configured-types',
    REGISTERED_AUTH_PROVIDERS: 'auth:registered-providers',
    PLAN_LIMITS_INPUTS: 'plan-limits:inputs',
  },
}))

// --- DB mocks ---
const mockInsert = vi.fn()
const mockDelete = vi.fn()
const mockFindMany = vi.fn()

type CredTx = {
  insert: (...args: unknown[]) => unknown
  delete: (...args: unknown[]) => unknown
  update: (...args: unknown[]) => unknown
}

vi.mock('@/lib/server/db', async (importOriginal) => {
  const tx: CredTx = {
    insert: (...args: unknown[]) => mockInsert(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
    update: vi.fn(() => ({ set: () => ({ where: () => Promise.resolve() }) })),
  }
  return {
    // Spread the real db module so tables/operators stay current; override only what this suite drives.
    ...(await importOriginal<typeof import('@/lib/server/db')>()),
    db: {
      insert: (...args: unknown[]) => mockInsert(...args),
      delete: (...args: unknown[]) => mockDelete(...args),
      query: {
        integrationPlatformCredentials: {
          findMany: (...args: unknown[]) => mockFindMany(...args),
        },
      },
      transaction: async (fn: (tx: CredTx) => unknown) => fn(tx),
    },
    eq: vi.fn(),
  }
})

vi.mock('@/lib/server/auth/config-version', () => ({
  bumpAuthConfigVersionInTx: vi.fn(),
}))

vi.mock('@/lib/server/auth', () => ({
  resetAuth: vi.fn(),
}))

vi.mock('@/lib/server/integrations/encryption', () => ({
  encryptPlatformCredentials: vi.fn().mockReturnValue('encrypted'),
  decryptPlatformCredentials: vi.fn(),
}))

vi.mock('@quackback/ids', () => ({
  generateId: vi.fn().mockReturnValue('platform_cred_1'),
}))

const { savePlatformCredentials, deletePlatformCredentials, getConfiguredIntegrationTypes } =
  await import('../platform-credential.service')

beforeEach(() => {
  vi.clearAllMocks()
  mockCacheDel.mockResolvedValue(undefined)
  mockCacheSet.mockResolvedValue(undefined)
  // insert chain: .values().onConflictDoUpdate()
  mockInsert.mockReturnValue({
    values: vi.fn().mockReturnValue({
      onConflictDoUpdate: vi.fn().mockResolvedValue(undefined),
    }),
  })
  // delete chain: .where().returning()
  mockDelete.mockReturnValue({
    where: vi.fn().mockReturnValue({ returning: vi.fn().mockResolvedValue([]) }),
  })
})

describe('platform credential cache invalidation', () => {
  it('savePlatformCredentials invalidates WORKSPACE_SETTINGS + PLATFORM_INTEGRATION_TYPES caches', async () => {
    await savePlatformCredentials({
      integrationType: 'slack',
      credentials: { clientId: 'id', clientSecret: 'secret' },
      principalId: 'principal_1' as PrincipalId,
    })

    expect(mockCacheDel).toHaveBeenCalledWith(
      'settings:workspace',
      'platform-cred:configured-types',
      'auth:registered-providers',
      'plan-limits:inputs'
    )
  })

  it('deletePlatformCredentials invalidates WORKSPACE_SETTINGS + PLATFORM_INTEGRATION_TYPES caches', async () => {
    await deletePlatformCredentials('slack')

    expect(mockCacheDel).toHaveBeenCalledWith(
      'settings:workspace',
      'platform-cred:configured-types',
      'auth:registered-providers',
      'plan-limits:inputs'
    )
  })
})

describe('getConfiguredIntegrationTypes caching', () => {
  it('returns cached set without hitting DB on cache hit', async () => {
    mockCacheGet.mockResolvedValue(['slack', 'auth_github'])

    const result = await getConfiguredIntegrationTypes()

    expect(result).toBeInstanceOf(Set)
    expect(Array.from(result)).toEqual(['slack', 'auth_github'])
    expect(mockCacheGet).toHaveBeenCalledWith('platform-cred:configured-types')
    expect(mockFindMany).not.toHaveBeenCalled()
    expect(mockCacheSet).not.toHaveBeenCalled()
  })

  it('queries DB and caches the type list with 1h TTL on cache miss', async () => {
    mockCacheGet.mockResolvedValue(null)
    mockFindMany.mockResolvedValue([
      { integrationType: 'slack' },
      { integrationType: 'auth_github' },
    ])

    const result = await getConfiguredIntegrationTypes()

    expect(Array.from(result).sort()).toEqual(['auth_github', 'slack'])
    expect(mockFindMany).toHaveBeenCalledTimes(1)
    expect(mockCacheSet).toHaveBeenCalledWith(
      'platform-cred:configured-types',
      ['slack', 'auth_github'],
      3600
    )
  })

  it('handles empty DB result without crashing', async () => {
    mockCacheGet.mockResolvedValue(null)
    mockFindMany.mockResolvedValue([])

    const result = await getConfiguredIntegrationTypes()

    expect(result.size).toBe(0)
    expect(mockCacheSet).toHaveBeenCalledWith('platform-cred:configured-types', [], 3600)
  })
})
