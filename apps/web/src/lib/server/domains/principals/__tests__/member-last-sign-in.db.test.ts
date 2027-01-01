import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { principal, session, user } from '@/lib/server/db'
import { fetchTeamMembersAndInvitations } from '@/lib/server/functions/settings'
import { listTeamMembers } from '../principal.service'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/functions/auth-helpers', () => ({ requireAuth: vi.fn() }))
vi.mock('@/lib/server/domains/settings/tier-limits.service', () => ({
  getTierLimits: async () => ({ maxTeamSeats: null }),
}))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain: Record<string, unknown> = {}
    chain.validator = () => chain
    chain.handler = (handler: unknown) => handler
    return chain
  },
}))

const fixture = await createDbTestFixture()
const earlier = new Date('2026-01-01T12:00:00Z')
const later = new Date('2026-01-02T12:00:00Z')

describe('member last sign-in', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it.each([
    ['SSO after session cleanup', later, [], later],
    ['newer SSO', later, [earlier], later],
    ['newer session', earlier, [earlier, later], later],
    ['session only', null, [later], later],
    ['never signed in', null, [], null],
  ] as const)('%s', async (_, lastSsoSignInAt, sessions, expected) => {
    const userId = createId('user')
    const id = createId('principal')
    await testDb.insert(user).values({ id: userId, name: 'Teammate' })
    await testDb.insert(principal).values({
      id,
      userId,
      type: 'user',
      role: 'member',
      createdAt: earlier,
      lastSsoSignInAt,
    })
    for (const createdAt of sessions) {
      const token = crypto.randomUUID()
      await testDb.insert(session).values({
        id: token,
        token,
        userId,
        createdAt,
        updatedAt: createdAt,
        expiresAt: new Date('2027-01-01'),
      })
    }

    const members = await listTeamMembers()
    const settings = await fetchTeamMembersAndInvitations()
    expect.soft(members.find((m) => m.id === id)?.lastSignInAt).toEqual(expected)
    const at = settings.members.find((m) => m.id === id)?.lastSignInAt
    expect(at ? new Date(at) : at).toEqual(expected)
  })
})
