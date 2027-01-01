import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, principal, session, user } from '@/lib/server/db'
import { hooksAfter } from '../hooks'
import { makeWorkspace, makeVerifiedDomain } from './_helpers'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('better-auth/api', () => ({ createAuthMiddleware: (fn: unknown) => fn }))
vi.mock('@/lib/server/audit/log', () => ({ recordAuditEvent: vi.fn() }))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))
vi.mock('better-auth/cookies', () => ({ deleteSessionCookie: vi.fn() }))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({
  getWorkspaceSettings: async () => makeWorkspace({}),
}))
vi.mock('@/lib/server/auth/registered-providers', () => ({
  getRegisteredOidcProviderIds: async () => new Set(['sso']),
}))
vi.mock('@/lib/server/domains/settings/identity-providers.service', () => ({
  listIdentityProviders: async () => [
    {
      registrationId: 'sso',
      domains: [makeVerifiedDomain('example.org', false)],
      showButton: false,
    },
  ],
}))

const fixture = await createDbTestFixture()
beforeEach(fixture.begin)
afterEach(fixture.rollback)
afterAll(fixture.close)

it.each([
  ['example.org', false, null],
  ['outside.example', false, 'oauth_method_not_allowed'],
  ['example.org', true, 'account_blocked'],
] as const)(
  'records only accepted SSO sign-ins (%s, blocked %s)',
  async (domain, blocked, error) => {
    const userId = createId('user')
    const email = `person-${userId}@${domain}`
    const token = crypto.randomUUID()
    const previous = new Date('2025-01-01T00:00:00Z')
    await testDb.insert(user).values({ id: userId, name: 'Person', email, createdAt: previous })
    await testDb.insert(principal).values({
      id: createId('principal'),
      userId,
      type: 'user',
      role: 'user',
      createdAt: previous,
      lastSsoSignInAt: previous,
      blockedAt: blocked ? new Date() : null,
    })
    // Keep bootstrap promotion out of the blocked customer case.
    await testDb.insert(principal).values({
      id: createId('principal'),
      type: 'user',
      role: 'admin',
      createdAt: previous,
    })
    await testDb.insert(session).values({
      id: token,
      token,
      userId,
      createdAt: new Date(),
      updatedAt: new Date(),
      expiresAt: new Date('2027-01-01'),
    })

    const run = hooksAfter as unknown as (ctx: unknown) => Promise<void>
    const result = run({
      path: '/callback/:id',
      params: { id: 'sso' },
      context: { newSession: { user: { id: userId, email }, session: { token } } },
      redirect: (url: string) => new Error(url),
    })
    if (error) {
      await expect(result).rejects.toThrow(error)
      expect(
        await testDb.query.session.findFirst({ where: eq(session.token, token) })
      ).toBeUndefined()
    } else {
      await result
    }
    const person = await testDb.query.principal.findFirst({ where: eq(principal.userId, userId) })
    if (error) expect(person?.lastSsoSignInAt).toEqual(previous)
    else expect(person?.lastSsoSignInAt?.getTime()).toBeGreaterThan(previous.getTime())
  }
)
