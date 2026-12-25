import { describe, it, expect, vi, beforeEach } from 'vitest'
import { createId, type UserId } from '@quackback/ids'
import {
  operations,
  mockSelectWhere,
  mockTransaction,
  opsFor,
  resetDbMockState,
} from '@/lib/server/__tests__/principal-merge-db-mock'

// Pure-orchestration pins that a rolled-back real-DB run cannot observe:
// transaction wrapping, teardown ordering masked by CASCADE, and option
// branches. Row movement, SQL validity, and constraint semantics live in
// merge-anonymous.db.test.ts (real DB); per-step registry behavior lives in
// principals/__tests__/principal-repoint.test.ts.
const testCustomers = vi.hoisted(() => new Set<string>())
vi.mock('@/lib/server/test-data', () => ({
  isTestCustomer: async (id: string) => testCustomers.has(id),
  isTestConversation: async () => false,
  testOwnerOf: async (id: string) => (testCustomers.has(id) ? 'principal_owner' : null),
  activeTestOwnerOf: async () => null,
  notTestPrincipal: () => ({}),
}))
vi.mock('@/lib/server/db', async () =>
  (await import('@/lib/server/__tests__/principal-merge-db-mock')).mockDbModule()
)

vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { PRINCIPAL_BY_USER: (id: string) => `principal:user:${id}` },
}))

import { mergeAnonymousToIdentified, absorbSignupIntoAnonymous } from '../merge-anonymous'

const ANON_PRINCIPAL_ID = createId('principal')
const TARGET_PRINCIPAL_ID = createId('principal')
const ANON_USER_ID = 'user_anon' as UserId

beforeEach(() => {
  resetDbMockState()
  mockSelectWhere.mockReset().mockResolvedValue([])
})

describe('mergeAnonymousToIdentified', () => {
  beforeEach(() => {
    mockSelectWhere.mockReturnValueOnce({
      orderBy: (column: string) => ({
        for: async (mode: string) => {
          operations.push(`lock:${column}:${mode}`)
          return [
            { id: ANON_PRINCIPAL_ID, userId: ANON_USER_ID, type: 'anonymous' },
            { id: TARGET_PRINCIPAL_ID, type: 'user', role: 'user' },
          ]
        },
      }),
    })
  })
  const defaultParams = {
    anonPrincipalId: ANON_PRINCIPAL_ID,
    targetPrincipalId: TARGET_PRINCIPAL_ID,
    anonUserId: ANON_USER_ID,
    anonDisplayName: 'Curious Penguin',
    targetDisplayName: 'Jane Doe',
  }

  it("never folds a teammate's test customer into a real identity", async () => {
    testCustomers.add(defaultParams.anonPrincipalId)
    try {
      expect(await mergeAnonymousToIdentified(defaultParams)).toBe(false)
      expect(mockTransaction).not.toHaveBeenCalled()
      expect(operations).toEqual([])
    } finally {
      testCustomers.clear()
    }
  })

  it('runs the merge inside a single database transaction', async () => {
    expect(await mergeAnonymousToIdentified(defaultParams)).toBe(true)
    expect(mockTransaction).toHaveBeenCalledTimes(1)
    expect(operations.slice(0, 2)).toEqual(['execute', 'lock:principal.id:no key update'])
  })

  it('leaves both people alone if the visitor now belongs to a different account', async () => {
    expect(
      await mergeAnonymousToIdentified({ ...defaultParams, anonUserId: createId('user') })
    ).toBe(false)
    expect(operations).toEqual(['execute', 'lock:principal.id:no key update'])
  })

  it('passes display names through so the notification title fixup runs', async () => {
    await mergeAnonymousToIdentified(defaultParams)

    // Three ops = self-notification delete, title rewrite, re-point. The
    // rewrite only runs when the orchestrator forwards displayNames; the
    // registry-level branches are pinned in principal-repoint.test.ts.
    expect(opsFor('in_app_notifications')).toEqual([
      'delete:in_app_notifications',
      'update:in_app_notifications',
      'update:in_app_notifications',
    ])
  })

  it('deletes the principal before the account and leaves session removal to the database', async () => {
    // Not observable on a real DB: deleting the user first would CASCADE the
    // principal away and leave the same end state, so the ordering (principal
    // references userId) is pinned here on the ops log.
    await mergeAnonymousToIdentified(defaultParams)

    const principalIdx = operations.indexOf('delete:principal')
    expect(principalIdx).toBeGreaterThanOrEqual(0)
    expect(principalIdx).toBeLessThan(operations.indexOf('delete:user'))
    expect(operations).not.toContain('delete:session')
  })
})

describe('absorbSignupIntoAnonymous', () => {
  const NEW_USER_ID = 'user_new' as UserId
  const NEW_PRINCIPAL_ID = createId('principal')

  const defaultParams = {
    anonUserId: ANON_USER_ID,
    anonPrincipalId: ANON_PRINCIPAL_ID,
    newUserId: NEW_USER_ID,
    newUserPrincipalId: NEW_PRINCIPAL_ID,
    name: 'Jane Doe',
    email: 'jane@example.com',
    image: null,
    displayName: 'Jane Doe',
  }

  beforeEach(() => {
    const lock = {
      orderBy: (column: string) => ({
        for: async (mode: string) => {
          operations.push(`lock:${column}:${mode}`)
          return []
        },
      }),
    }
    mockSelectWhere.mockReturnValueOnce(lock).mockReturnValueOnce(lock)
  })

  it('runs inside a single transaction', async () => {
    await absorbSignupIntoAnonymous(defaultParams)
    expect(mockTransaction).toHaveBeenCalledTimes(1)
  })

  it('writes the surviving principal before its user account', async () => {
    await absorbSignupIntoAnonymous(defaultParams)
    expect(operations.slice(0, 5)).toEqual([
      'execute',
      'lock:principal.id:no key update',
      'lock:user.id:update',
      'update:account',
      'update:session',
    ])
    const principal = operations.lastIndexOf('update:principal')
    expect(principal).toBeGreaterThanOrEqual(0)
    expect(operations.lastIndexOf('update:user')).toBeGreaterThan(principal)
  })

  it('skips the registry when the new user never got a principal', async () => {
    await absorbSignupIntoAnonymous({ ...defaultParams, newUserPrincipalId: null })

    expect(operations).not.toContain('update:post_votes')
    expect(operations).not.toContain('delete:principal')
    expect(operations).toContain('delete:user')
  })
})
