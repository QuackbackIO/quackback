/**
 * Real-DB coverage for what POST /api/widget/identify leaves standing when a
 * signed token is the first proof of a stored person's address.
 *
 * A token that turns an existing account from unverified to verified removes
 * the sign-in links and sessions the account gathered before the proof, in
 * the same write as the flag. The session the route returns is created after
 * that, so it is the only one left. Every other identify leaves them alone.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { account, eq, principal, session, user } from '@/lib/server/db'
import { createHmac } from 'crypto'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const SECRET = 'identify-unproven-access-secret'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

vi.mock('@/lib/server/domains/settings/settings.widget', () => ({
  getWidgetConfig: vi.fn(async () => ({ enabled: true })),
  getWidgetSecret: vi.fn(async () => 'identify-unproven-access-secret'),
}))

vi.mock('@/lib/server/auth/widget-rate-limit', () => ({
  checkWidgetIdentifyRateLimit: vi.fn(async () => ({ allowed: true })),
}))

vi.mock('@/lib/server/cache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/cache')>()),
  cacheDel: vi.fn(async () => undefined),
}))

vi.mock('@/lib/server/domains/changelog/changelog-subscription.service', () => ({
  ensureAutoSubscribed: vi.fn(async () => undefined),
}))

import { Route } from '../identify'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db
      .select({ id: user.id, ext: user.externalId, verified: user.emailVerified })
      .from(user)
      .limit(0)
    await db.select({ id: principal.id }).from(principal).limit(0)
    await db.select({ id: account.id, providerId: account.providerId }).from(account).limit(0)
    await db.select({ id: session.id }).from(session).limit(0)
  },
})

type RouteOpts = {
  server: { handlers: { POST: (args: { request: Request }) => Promise<Response> } }
}
const { POST } = (Route as unknown as { options: RouteOpts }).options.server.handlers

function sign(payload: Record<string, unknown>): string {
  const now = Math.floor(Date.now() / 1000)
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify({ iat: now, exp: now + 300, ...payload })).toString(
    'base64url'
  )
  const sig = createHmac('sha256', SECRET).update(`${header}.${body}`).digest('base64url')
  return `${header}.${body}.${sig}`
}

function identify(claims: Record<string, unknown>): Promise<Response> {
  return POST({
    request: new Request('http://test/api/widget/identify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ssoToken: sign(claims) }),
    }),
  })
}

const tag = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

interface Person {
  userId: UserId
  email: string
  sessionIds: string[]
}

/** A person who signs in with a password and a provider, with two live sessions. */
async function seedSignedInPerson(opts: {
  emailVerified: boolean
  externalId?: string
  role?: 'user' | 'admin'
}): Promise<Person> {
  const userId = createId('user') as UserId
  const email = `person-${tag()}@example.com`
  await testDb.insert(user).values({
    id: userId,
    name: 'Person',
    email,
    emailVerified: opts.emailVerified,
    externalId: opts.externalId ?? null,
  })
  await testDb.insert(principal).values({
    id: createId('principal') as PrincipalId,
    userId,
    role: opts.role ?? 'user',
    type: 'user',
    displayName: 'Person',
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
  const sessionIds: string[] = []
  for (const scope of ['portal', 'widget']) {
    const id = `sess-${tag()}`
    sessionIds.push(id)
    await testDb.insert(session).values({
      id,
      token: `tok-${tag()}`,
      userId,
      scope,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  }
  return { userId, email, sessionIds }
}

async function standing(person: Person) {
  const accounts = await testDb
    .select({ providerId: account.providerId })
    .from(account)
    .where(eq(account.userId, person.userId))
  const sessions = await testDb
    .select({ id: session.id, token: session.token })
    .from(session)
    .where(eq(session.userId, person.userId))
  const [row] = await testDb
    .select({ emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.id, person.userId))
  return {
    providers: accounts.map((a) => a.providerId).sort(),
    earlierSessions: sessions.filter((s) => person.sessionIds.includes(s.id)).length,
    tokens: sessions.map((s) => s.token),
    emailVerified: row?.emailVerified,
  }
}

async function returnedToken(res: Response): Promise<string> {
  const body = (await res.json()) as { sessionToken: string }
  return body.sessionToken
}

describe.skipIf(!fixture.available)(
  'widget identify clears access that predates the proof of an address',
  () => {
    beforeEach(fixture.begin)
    afterEach(fixture.rollback)
    afterAll(fixture.close)

    it('removes earlier sign-in links and sessions when the token first verifies the address', async () => {
      const person = await seedSignedInPerson({ emailVerified: false })

      const res = await identify({ sub: `sub-${tag()}`, email: person.email })

      expect(res.status).toBe(200)
      const after = await standing(person)
      expect(after.emailVerified).toBe(true)
      expect(after.providers).toEqual([])
      expect(after.earlierSessions).toBe(0)
      // The session this identify returns is the one left.
      expect(after.tokens).toEqual([await returnedToken(res)])
    })

    it('does the same for a person the token finds by subject', async () => {
      const sub = `sub-${tag()}`
      const person = await seedSignedInPerson({ emailVerified: false, externalId: sub })

      const res = await identify({ sub, email: person.email, email_verified: true })

      expect(res.status).toBe(200)
      const after = await standing(person)
      expect(after.emailVerified).toBe(true)
      expect(after.providers).toEqual([])
      expect(after.earlierSessions).toBe(0)
    })

    it('keeps everything for a person whose address is already verified', async () => {
      const person = await seedSignedInPerson({ emailVerified: true })

      const res = await identify({ sub: `sub-${tag()}`, email: person.email, name: 'Renamed' })

      expect(res.status).toBe(200)
      const after = await standing(person)
      expect(after.emailVerified).toBe(true)
      expect(after.providers).toEqual(['credential', 'github'])
      expect(after.earlierSessions).toBe(2)
    })

    it('keeps everything when the token marks the address unverified', async () => {
      const sub = `sub-${tag()}`
      const person = await seedSignedInPerson({ emailVerified: false, externalId: sub })

      const res = await identify({ sub, email: person.email, email_verified: false })

      expect(res.status).toBe(200)
      const after = await standing(person)
      expect(after.emailVerified).toBe(false)
      expect(after.providers).toEqual(['credential', 'github'])
      expect(after.earlierSessions).toBe(2)
    })

    it("keeps a teammate's sign-in and leaves their row as it is", async () => {
      const person = await seedSignedInPerson({ emailVerified: false, role: 'admin' })

      await identify({ sub: `sub-${tag()}`, email: person.email })

      const after = await standing(person)
      expect(after.emailVerified).toBe(false)
      expect(after.providers).toEqual(['credential', 'github'])
      expect(after.earlierSessions).toBe(2)
    })
  }
)
