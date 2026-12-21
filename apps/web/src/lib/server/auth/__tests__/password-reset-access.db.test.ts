// @vitest-environment node
/**
 * What a completed password reset leaves standing, against real Postgres and
 * the production auth instance (`getAuth()`: the real hooks and plugins).
 *
 * A reset is proof of the mailbox: the person received the emailed token and
 * used it. Every session that existed before it ends. When the address was not
 * verified before, the reset is also the first proof of it, so sign-in links
 * made before the proof are removed and only the password just set remains.
 *
 * Only the logger, request headers and the reset email are stood in for. Every
 * write rolls back with the fixture transaction.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { account, eq, oauthResource, principal, session, settings, user } from '@/lib/server/db'
import { ensureMcpOauthResource } from '@/lib/server/auth/ensure-mcp-oauth-resource'
import { API_KEY_SCOPES } from '@/lib/server/domains/api-keys/api-key-scopes'

vi.hoisted(() => {
  process.env.BASE_URL = 'https://password-reset.example'
  process.env.SECRET_KEY = 'test-secret-key-for-password-reset-access-0123456789'
})

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const hoisted = vi.hoisted(() => {
  const log: Record<string, unknown> = new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (prop === 'child') return () => log
        if (prop === 'level') return 'info'
        if (prop === 'isLevelEnabled') return () => true
        if (prop === 'then') return undefined
        return () => undefined
      },
    }
  )
  return { log, resetLinks: [] as string[] }
})

vi.mock('@/lib/server/logger', () => ({ logger: hoisted.log }))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => new Headers(),
}))
// The reset email: the link it would carry is kept for the test to follow.
vi.mock('@/lib/server/auth/password-reset-email', () => ({
  sendPasswordResetLink: async (_user: { id: string }, url: string) => {
    hoisted.resetLinks.push(url)
  },
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id, verified: user.emailVerified }).from(user).limit(0)
    await db.select({ id: session.id }).from(session).limit(0)
    await db.select({ id: account.id, providerId: account.providerId }).from(account).limit(0)
  },
})

const HOST = 'password-reset.example'
const ORIGIN = `https://${HOST}`
const OLD_PASSWORD = 'correct-horse-battery-staple'
const NEW_PASSWORD = 'a-new-password-chosen-after-the-email'

const suffix = () => Math.random().toString(36).slice(2, 10)

async function getAuth() {
  const { getAuth } = await import('@/lib/server/auth/index')
  return getAuth()
}

async function call(
  method: 'GET' | 'POST',
  path: string,
  opts: { token?: string; body?: unknown } = {}
): Promise<Response> {
  const auth = await getAuth()
  const headers: Record<string, string> = { host: HOST, origin: ORIGIN }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  return auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    })
  )
}

/** The session a token resolves to through the handler, or null. */
async function sessionOf(token: string): Promise<{ user: { email: string } } | null> {
  const res = await call('GET', '/get-session', { token })
  expect(res.status).toBe(200)
  return (await res.json()) as { user: { email: string } } | null
}

describe.skipIf(!fixture.available)('what a password reset leaves standing', () => {
  let email: string
  let userId: UserId

  async function seedPerson(opts: { emailVerified: boolean }) {
    userId = createId('user') as UserId
    email = `person-${suffix()}@example.com`
    await testDb
      .insert(user)
      .values({ id: userId, name: 'Person', email, emailVerified: opts.emailVerified })
    await testDb.insert(principal).values({
      id: createId('principal') as PrincipalId,
      userId,
      role: 'user',
      displayName: 'Person',
      createdAt: new Date(),
    })
    const context = await (await getAuth()).$context
    await testDb.insert(account).values({
      id: createId('account' as never) as unknown as string,
      accountId: userId,
      providerId: 'credential',
      userId,
      password: await context.password.hash(OLD_PASSWORD),
      createdAt: new Date(),
      updatedAt: new Date(),
    } as typeof account.$inferInsert)
    // A provider sign-in linked to the account before the reset.
    await testDb.insert(account).values({
      id: createId('account' as never) as unknown as string,
      accountId: `provider-subject-${suffix()}`,
      providerId: 'github',
      userId,
      createdAt: new Date(),
      updatedAt: new Date(),
    } as typeof account.$inferInsert)
  }

  async function signIn(password: string): Promise<Response> {
    return call('POST', '/sign-in/email', { body: { email, password } })
  }

  async function signedInToken(): Promise<string> {
    const res = await signIn(OLD_PASSWORD)
    expect(res.status, await res.clone().text()).toBe(200)
    const token = res.headers.get('set-auth-token')
    expect(token).toBeTruthy()
    return token!
  }

  /** Ask for a reset, follow the emailed link's token, set the new password. */
  async function resetPassword(): Promise<void> {
    hoisted.resetLinks.length = 0
    const asked = await call('POST', '/request-password-reset', {
      body: { email, redirectTo: '/auth/reset-password' },
    })
    expect(asked.status, await asked.clone().text()).toBe(200)
    expect(hoisted.resetLinks).toHaveLength(1)
    const token = new URL(hoisted.resetLinks[0]!).pathname.split('/').pop()
    const done = await call('POST', '/reset-password', {
      body: { newPassword: NEW_PASSWORD, token },
    })
    expect(done.status, await done.clone().text()).toBe(200)
  }

  async function providersOf(): Promise<string[]> {
    const rows = await testDb
      .select({ providerId: account.providerId })
      .from(account)
      .where(eq(account.userId, userId))
    return rows.map((r) => r.providerId).sort()
  }

  async function sessionCount(): Promise<number> {
    const rows = await testDb
      .select({ id: session.id })
      .from(session)
      .where(eq(session.userId, userId))
    return rows.length
  }

  async function isVerified(): Promise<boolean> {
    const [row] = await testDb
      .select({ emailVerified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId))
    return row!.emailVerified
  }

  beforeEach(async () => {
    await fixture.begin()
    await ensureMcpOauthResource({
      db: testDb as unknown as Parameters<typeof ensureMcpOauthResource>[0]['db'],
      table: oauthResource,
      identifier: `${ORIGIN}/api/mcp`,
      allowedScopes: API_KEY_SCOPES,
    })
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Acme',
      slug: `acme-${suffix()}`,
      createdAt: new Date(),
      authConfig: JSON.stringify({ oauth: { password: true } }),
    })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it('on an address not verified before: ends every earlier session and keeps only the new password', async () => {
    await seedPerson({ emailVerified: false })
    const first = await signedInToken()
    const second = await signedInToken()
    expect((await sessionOf(first))?.user.email).toBe(email)
    expect(await sessionCount()).toBe(2)

    await resetPassword()

    expect(await sessionOf(first)).toBeNull()
    expect(await sessionOf(second)).toBeNull()
    expect(await sessionCount()).toBe(0)
    expect(await providersOf()).toEqual(['credential'])
    expect(await isVerified()).toBe(true)
    expect((await signIn(OLD_PASSWORD)).status).toBe(401)
    expect((await signIn(NEW_PASSWORD)).status).toBe(200)
  })

  it('on a verified address: ends every earlier session and keeps the linked sign-in', async () => {
    await seedPerson({ emailVerified: true })
    const earlier = await signedInToken()
    expect((await sessionOf(earlier))?.user.email).toBe(email)

    await resetPassword()

    expect(await sessionOf(earlier)).toBeNull()
    expect(await sessionCount()).toBe(0)
    expect(await providersOf()).toEqual(['credential', 'github'])
    expect(await isVerified()).toBe(true)
    expect((await signIn(NEW_PASSWORD)).status).toBe(200)
  })
})
