/**
 * Principal cache invalidation tests.
 *
 * Verifies that updateMemberRole and removeTeamMember invalidate the
 * PRINCIPAL_BY_USER cache so the SSR bootstrap sees role changes
 * without waiting for the 5min TTL.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'
import type { PrincipalId, UserId } from '@quackback/ids'

const mockCacheDel = vi.fn()

vi.mock('@/lib/server/domains/principals/membership-sync', () => ({
  enqueueMembershipSync: vi.fn(async () => {}),
}))

vi.mock('@/lib/server/cache', () => ({
  cacheDel: (...args: unknown[]) => mockCacheDel(...args),
  CACHE_KEYS: {
    PRINCIPAL_BY_USER: (userId: string) => `principal:user:${userId}`,
  },
}))

const mockFindFirst = vi.fn()
const mockSelect = vi.fn()
const mockUpdate = vi.fn()

vi.mock('@/lib/server/db', async (importOriginal) => ({
  // Spread the real db module so tables/operators stay current; override only what this suite drives.
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: { principal: { findFirst: (...a: unknown[]) => mockFindFirst(...a) } },
    select: (...a: unknown[]) => mockSelect(...a),
    update: (...a: unknown[]) => mockUpdate(...a),
  },
  // Drizzle helpers — only need to be defined, not functional.
  eq: vi.fn(),
  ne: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  sql: vi.fn(() => ({ as: vi.fn() })),
  ilike: vi.fn(),
}))

const { updateMemberRole, removeTeamMember } = await import('../principal.service')

const ACTING = 'principal_acting' as PrincipalId
const TARGET = 'principal_target' as PrincipalId
const TARGET_USER = 'user_target' as UserId

beforeEach(() => {
  vi.clearAllMocks()
  mockCacheDel.mockResolvedValue(undefined)

  // db.update(principal).set(...).where(...) chain — terminates as a Promise.
  mockUpdate.mockReturnValue({
    set: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue(undefined) }),
  })

  // Both LAST_ADMIN guards in updateMemberRole + removeTeamMember run
  // db.select({count}).from(principal).where(...). Return count=2 so the
  // guards pass and the mutation proceeds.
  mockSelect.mockReturnValue({
    from: vi.fn().mockReturnValue({ where: vi.fn().mockResolvedValue([{ count: 2 }]) }),
  })
})

describe('updateMemberRole', () => {
  it('invalidates PRINCIPAL_BY_USER for the target user after role change', async () => {
    mockFindFirst.mockResolvedValue({
      id: TARGET,
      userId: TARGET_USER,
      type: 'user',
      role: 'admin',
    })

    await updateMemberRole(TARGET, 'member', ACTING, null, undefined, {
      granterRole: 'admin',
      granterPermissions: ALL_PERMISSIONS,
    })

    expect(mockCacheDel).toHaveBeenCalledWith(`principal:user:${TARGET_USER}`)
  })

  it('cannot change or remove a service principal via the team roster', async () => {
    // Service principals (API keys) have userId=null; nothing to invalidate.
    mockFindFirst.mockResolvedValue({
      id: TARGET,
      userId: null,
      type: 'service',
      role: 'admin',
    })

    await expect(
      updateMemberRole(TARGET, 'member', ACTING, null, undefined, {
        granterRole: 'admin',
        granterPermissions: ALL_PERMISSIONS,
      })
    ).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' })
    await expect(
      removeTeamMember(TARGET, ACTING, null, undefined, { granterRole: 'admin' })
    ).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' })

    expect(mockCacheDel).not.toHaveBeenCalled()
  })

  it('refuses to change the role of a support principal', async () => {
    mockFindFirst.mockResolvedValue({
      id: TARGET,
      userId: TARGET_USER,
      type: 'support',
      role: 'admin',
    })
    await expect(updateMemberRole(TARGET, 'member', ACTING)).rejects.toMatchObject({
      code: 'MEMBER_NOT_FOUND',
    })
    expect(mockCacheDel).not.toHaveBeenCalled()
  })
})

describe('removeTeamMember', () => {
  it('invalidates PRINCIPAL_BY_USER for the target user after removal', async () => {
    mockFindFirst.mockResolvedValue({
      id: TARGET,
      userId: TARGET_USER,
      type: 'user',
      role: 'member',
    })

    await removeTeamMember(TARGET, ACTING)

    expect(mockCacheDel).toHaveBeenCalledWith(`principal:user:${TARGET_USER}`)
  })

  it('refuses to remove a support principal', async () => {
    mockFindFirst.mockResolvedValue({
      id: TARGET,
      userId: TARGET_USER,
      type: 'support',
      role: 'admin',
    })
    await expect(removeTeamMember(TARGET, ACTING)).rejects.toMatchObject({
      code: 'MEMBER_NOT_FOUND',
    })
    expect(mockCacheDel).not.toHaveBeenCalled()
  })
})
