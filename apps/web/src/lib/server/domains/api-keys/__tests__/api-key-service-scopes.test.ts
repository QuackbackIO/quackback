/**
 * createApiKey scope handling: validates the requested scopes against the
 * vocabulary, stores them as a JSON array, and returns the parsed scopes on
 * the created key. A personal key without scopes stores NULL (full authority);
 * a workspace key without scopes is refused.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PrincipalId, RoleId } from '@quackback/ids'

const mockInsertValues = vi.fn()
const mockFindFirst = vi.fn()

vi.mock('@/lib/server/db', async (importOriginal) => {
  // createApiKey writes the principal, key and grant in one transaction; the
  // fake transaction hands the same fake db to the callback.
  const fakeDb: Record<string, unknown> = {
    transaction: (fn: (tx: unknown) => unknown) => fn(fakeDb),
    insert: () => ({
      values: (v: unknown) => {
        mockInsertValues(v)
        return {
          returning: () =>
            Promise.resolve([
              {
                id: 'api_key_new',
                name: 'k',
                keyHash: 'h',
                keyPrefix: 'qb_x',
                createdById: 'principal_creator',
                principalId: 'principal_svc',
                lastUsedAt: null,
                expiresAt: null,
                createdAt: new Date(),
                revokedAt: null,
                scopes: (mockInsertValues.mock.calls.at(-1)?.[0] as { scopes: string | null })
                  .scopes,
              },
            ]),
        }
      },
    }),
    query: { principal: { findFirst: (...a: unknown[]) => mockFindFirst(...a) } },
  }
  return {
    // Spread the real db module so tables/operators stay current; override only what this suite drives.
    ...(await importOriginal<typeof import('@/lib/server/db')>()),
    db: fakeDb,
    eq: vi.fn(),
    and: vi.fn(),
    isNull: vi.fn(),
  }
})

vi.mock('@/lib/server/domains/principals/principal.service', () => ({
  createServicePrincipal: vi.fn().mockResolvedValue({ id: 'principal_svc' }),
}))

vi.mock('@/lib/server/domains/principals/principal.factory', () => ({
  setPrincipalRole: vi.fn(),
  updatePrincipalFields: vi.fn().mockResolvedValue(undefined),
  syncPrincipalProfileById: vi.fn(),
}))

vi.mock('@/lib/server/policy/permissions', async () => ({
  permissionsForPrincipal: async () =>
    new Set((await import('@/lib/shared/permissions')).ALL_PERMISSIONS),
}))

const { createApiKey } = await import('../api-key.service')
const { ValidationError } = await import('@/lib/shared/errors')

const CREATOR = 'principal_creator' as PrincipalId

beforeEach(() => {
  vi.clearAllMocks()
  mockFindFirst.mockResolvedValue({ role: 'admin', type: 'user', blockedAt: null })
})

describe('createApiKey scopes', () => {
  it('stores NULL when no scopes are provided (legacy full-authority key)', async () => {
    const result = await createApiKey({ name: 'CI key' }, CREATOR)
    expect(mockInsertValues.mock.calls[0][0].scopes).toBeNull()
    expect(result.apiKey.scopes).toBeNull()
  })

  it('stores the requested scopes as JSON and returns them parsed', async () => {
    const result = await createApiKey(
      { name: 'Read-only key', scopes: ['read:feedback', 'read:article'] },
      CREATOR
    )
    expect(JSON.parse(mockInsertValues.mock.calls[0][0].scopes)).toEqual([
      'read:feedback',
      'read:article',
    ])
    expect(result.apiKey.scopes).toEqual(['read:feedback', 'read:article'])
  })

  it('stores the sibling read when only a write is requested', async () => {
    const result = await createApiKey({ name: 'k', scopes: ['write:feedback'] }, CREATOR)
    expect(JSON.parse(mockInsertValues.mock.calls[0][0].scopes)).toEqual([
      'read:feedback',
      'write:feedback',
    ])
    expect(result.apiKey.scopes).toEqual(['read:feedback', 'write:feedback'])
  })

  it('does not invent a read:changelog scope', async () => {
    await createApiKey({ name: 'k', scopes: ['write:changelog'] }, CREATOR)
    expect(JSON.parse(mockInsertValues.mock.calls[0][0].scopes)).toEqual(['write:changelog'])
  })

  it('dedupes repeated scopes', async () => {
    await createApiKey(
      { name: 'k', scopes: ['read:feedback', 'read:feedback', 'write:feedback'] },
      CREATOR
    )
    expect(JSON.parse(mockInsertValues.mock.calls[0][0].scopes)).toEqual([
      'read:feedback',
      'write:feedback',
    ])
  })

  it('rejects scopes outside the vocabulary', async () => {
    await expect(
      createApiKey({ name: 'k', scopes: ['read:everything' as never, 'read:feedback'] }, CREATOR)
    ).rejects.toThrow(ValidationError)
    expect(mockInsertValues).not.toHaveBeenCalled()
  })

  it('refuses personal scopes on workspace keys before creating a principal', async () => {
    for (const scope of [
      'read:billing',
      'write:billing',
      'read:access',
      'write:access',
      'read:account',
      'write:account',
      'read:exports',
      'write:exports',
    ] as const) {
      await expect(
        createApiKey(
          { name: 'integration', kind: 'workspace', roleId: 'role_any' as RoleId, scopes: [scope] },
          CREATOR
        )
      ).rejects.toThrow('Unknown API key scope')
    }
    expect(mockInsertValues).not.toHaveBeenCalled()
  })

  it('refuses a workspace key without scopes, before anything is written', async () => {
    const granter = { permissions: [], role: 'admin' as const }
    for (const scopes of [undefined, null]) {
      await expect(
        createApiKey(
          { name: 'k', kind: 'workspace', roleId: 'role_any' as RoleId, scopes },
          CREATOR,
          granter
        )
      ).rejects.toThrow('Select at least one scope')
    }
    expect(mockInsertValues).not.toHaveBeenCalled()
  })

  it('rejects an empty scope list', async () => {
    await expect(createApiKey({ name: 'k', scopes: [] }, CREATOR)).rejects.toThrow(
      'Select at least one scope'
    )
    expect(mockInsertValues).not.toHaveBeenCalled()
  })
})
