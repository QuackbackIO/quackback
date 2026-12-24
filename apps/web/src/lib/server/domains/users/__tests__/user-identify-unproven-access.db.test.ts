/**
 * Real-DB coverage for what identifyPortalUser and updatePortalUser leave
 * standing when the caller vouches for a person's address.
 *
 * A call that turns an existing account from unverified to verified is the
 * first proof of that address. Sign-in links and sessions the account gathered
 * before the proof are removed in the same write, so nothing that predates the
 * proof still signs in. Every other call leaves them alone.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { account, eq, principal, session, user } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { PRINCIPAL_BY_USER: (id: string) => `principal:user:${id}` },
}))

import { identifyPortalUser, updatePortalUser } from '../user.identify'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id, verified: user.emailVerified }).from(user).limit(0)
    await db.select({ id: principal.id }).from(principal).limit(0)
    await db.select({ id: account.id, providerId: account.providerId }).from(account).limit(0)
    await db.select({ id: session.id }).from(session).limit(0)
  },
})

const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

interface Person {
  userId: UserId
  principalId: PrincipalId
  email: string
}

/** A portal user who signs in with a password and a provider, with two live sessions. */
async function seedSignedInPerson(opts: {
  emailVerified: boolean
  role?: 'user' | 'member' | 'admin'
}): Promise<Person> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  const email = `person-${tag()}@example.com`
  await testDb
    .insert(user)
    .values({ id: userId, name: 'Person', email, emailVerified: opts.emailVerified })
  await testDb.insert(principal).values({
    id: principalId,
    userId,
    role: opts.role ?? 'user',
    type: 'user',
    createdAt: new Date(),
  })
  await testDb.insert(account).values([
    {
      accountId: userId,
      providerId: 'credential',
      userId,
      password: 'stored-hash',
      updatedAt: new Date(),
    },
    { accountId: `subject-${tag()}`, providerId: 'github', userId, updatedAt: new Date() },
  ])
  for (const scope of ['portal', 'widget']) {
    await testDb.insert(session).values({
      id: `sess-${tag()}`,
      token: `tok-${tag()}`,
      userId,
      scope,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  }
  return { userId, principalId, email }
}

async function standing(userId: UserId) {
  const accounts = await testDb
    .select({ providerId: account.providerId })
    .from(account)
    .where(eq(account.userId, userId))
  const sessions = await testDb
    .select({ id: session.id })
    .from(session)
    .where(eq(session.userId, userId))
  const [row] = await testDb
    .select({ emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, userId))
  return {
    providers: accounts.map((a) => a.providerId).sort(),
    sessions: sessions.length,
    emailVerified: row?.emailVerified,
  }
}

const UNTOUCHED = { providers: ['credential', 'github'], sessions: 2 }

describe.skipIf(!fixture.available)(
  'vouching for an address clears access that predates it',
  () => {
    beforeEach(() => fixture.begin())
    afterEach(() => fixture.rollback())
    afterAll(() => fixture.close())

    describe('identifyPortalUser', () => {
      it('unverified to verified: removes every earlier sign-in link and session', async () => {
        const person = await seedSignedInPerson({ emailVerified: false })

        const result = await identifyPortalUser({ email: person.email, emailVerified: true })

        expect(result.emailVerifiedAsserted).toBe(true)
        expect(await standing(person.userId)).toEqual({
          providers: [],
          sessions: 0,
          emailVerified: true,
        })
      })

      it('leaves an unverified person alone when the call does not vouch', async () => {
        const person = await seedSignedInPerson({ emailVerified: false })

        await identifyPortalUser({ email: person.email, name: 'Renamed' })

        expect(await standing(person.userId)).toEqual({ ...UNTOUCHED, emailVerified: false })
      })

      it('leaves an already verified person alone when the call vouches again', async () => {
        const person = await seedSignedInPerson({ emailVerified: true })

        const result = await identifyPortalUser({ email: person.email, emailVerified: true })

        expect(result.emailVerifiedAsserted).toBe(false)
        expect(await standing(person.userId)).toEqual({ ...UNTOUCHED, emailVerified: true })
      })

      it('keeps the access of a verified person whose flag the call withdraws', async () => {
        const person = await seedSignedInPerson({ emailVerified: true })

        await identifyPortalUser({ email: person.email, emailVerified: false })

        expect(await standing(person.userId)).toEqual({ ...UNTOUCHED, emailVerified: false })
      })

      it('verifies a contact who never signed in, with nothing to remove', async () => {
        const email = `contact-${tag()}@example.com`
        const created = await identifyPortalUser({ email, name: 'Contact' })

        const result = await identifyPortalUser({ email, emailVerified: true })

        expect(result.emailVerifiedAsserted).toBe(true)
        expect(await standing(created.userId as UserId)).toEqual({
          providers: [],
          sessions: 0,
          emailVerified: true,
        })
      })

      it("verifies a teammate's address and leaves their sign-in alone", async () => {
        // A teammate's access comes from their place on the team, which an
        // admin gave them. Vouching for the address does not sign them out.
        for (const role of ['member', 'admin'] as const) {
          const person = await seedSignedInPerson({ emailVerified: false, role })

          const result = await identifyPortalUser({ email: person.email, emailVerified: true })

          expect(result.emailVerifiedAsserted).toBe(true)
          expect(await standing(person.userId)).toEqual({ ...UNTOUCHED, emailVerified: true })
        }
      })

      it('creates a new person verified', async () => {
        const email = `new-${tag()}@example.com`

        const result = await identifyPortalUser({ email, name: 'New', emailVerified: true })

        expect(result.created).toBe(true)
        expect(result.emailVerified).toBe(true)
      })
    })

    describe('updatePortalUser', () => {
      it('unverified to verified: removes every earlier sign-in link and session', async () => {
        const person = await seedSignedInPerson({ emailVerified: false })

        const result = await updatePortalUser(person.principalId, { emailVerified: true })

        expect(result.emailVerified).toBe(true)
        expect(await standing(person.userId)).toEqual({
          providers: [],
          sessions: 0,
          emailVerified: true,
        })
      })

      it('leaves an unverified person alone when the call does not vouch', async () => {
        const person = await seedSignedInPerson({ emailVerified: false })

        await updatePortalUser(person.principalId, { name: 'Renamed' })

        expect(await standing(person.userId)).toEqual({ ...UNTOUCHED, emailVerified: false })
      })

      it('leaves an already verified person alone when the call vouches again', async () => {
        const person = await seedSignedInPerson({ emailVerified: true })

        await updatePortalUser(person.principalId, { emailVerified: true, name: 'Renamed' })

        expect(await standing(person.userId)).toEqual({ ...UNTOUCHED, emailVerified: true })
      })
    })
  }
)
