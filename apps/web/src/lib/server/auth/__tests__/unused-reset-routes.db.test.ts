// @vitest-environment node
/**
 * The password reset routes this app does not use are closed to HTTP, asked
 * of the production auth instance against Postgres.
 *
 * A password is reset through the emailed link (`/request-password-reset`,
 * then `/reset-password`). The email-code plugin also routes a reset of its
 * own, which nothing in the dashboard, the portal or the widget calls, so it
 * is closed like the other unused routes in `http-disabled-paths.ts`.
 *
 * Each closed route is paired with a route the app does use, on the same
 * instance, so a 404 is the closed list and not a wrong base path, and the
 * plugin's other routes are shown to still work.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, oauthResource, session, settings, user, verification } from '@/lib/server/db'
import { ensureMcpOauthResource } from '@/lib/server/auth/ensure-mcp-oauth-resource'
import { API_KEY_SCOPES } from '@/lib/server/domains/api-keys/api-key-scopes'

vi.hoisted(() => {
  process.env.BASE_URL = 'https://unused-routes.example'
  process.env.SECRET_KEY = 'test-secret-key-for-unused-routes-0123456789abc'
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
  return { log }
})

vi.mock('@/lib/server/logger', () => ({ logger: hoisted.log }))
vi.mock('@tanstack/react-start/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-start/server')>()),
  getRequestHeaders: () => new Headers(),
}))

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id }).from(user).limit(0)
    await db.select({ identifier: verification.identifier }).from(verification).limit(0)
  },
})

const HOST = 'unused-routes.example'
const ORIGIN = `https://${HOST}`

const suffix = () => Math.random().toString(36).slice(2, 10)

async function getAuth() {
  const { getAuth } = await import('@/lib/server/auth/index')
  return getAuth()
}

async function post(path: string, body: unknown): Promise<Response> {
  const auth = await getAuth()
  return auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: 'POST',
      headers: { host: HOST, origin: ORIGIN, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  )
}

describe.skipIf(!fixture.available)('password reset routes the app does not use', () => {
  let email: string
  let userId: UserId

  beforeEach(async () => {
    await fixture.begin()
    await ensureMcpOauthResource({
      db: testDb as unknown as Parameters<typeof ensureMcpOauthResource>[0]['db'],
      table: oauthResource,
      identifier: `${ORIGIN}/api/mcp`,
      allowedScopes: API_KEY_SCOPES,
    })
    const authConfig = JSON.stringify({ oauth: { password: true, magicLink: true } })
    const [existing] = await testDb.select({ id: settings.id }).from(settings).limit(1)
    if (existing) {
      await testDb.update(settings).set({ authConfig }).where(eq(settings.id, existing.id))
    } else {
      await testDb.insert(settings).values({
        id: createId('workspace'),
        name: 'Acme',
        slug: `acme-${suffix()}`,
        createdAt: new Date(),
        authConfig,
      })
    }
    email = `person-${suffix()}@example.com`
    userId = createId('user') as UserId
    await testDb.insert(user).values({ id: userId, name: 'Person', email, emailVerified: true })
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  it.each([
    ['/email-otp/request-password-reset', (address: string) => ({ email: address })],
    ['/forget-password/email-otp', (address: string) => ({ email: address })],
    [
      '/email-otp/reset-password',
      (address: string) => ({ email: address, otp: '123456', password: 'a-new-password-1' }),
    ],
  ])('answers 404 to an HTTP request for %s', async (path, bodyFor) => {
    const res = await post(path, bodyFor(email))

    expect(res.status).toBe(404)
  })

  // The reset the app does use is a different route and stays served.
  it('still serves the emailed-link reset request', async () => {
    const res = await post('/request-password-reset', { email, redirectTo: '/' })

    expect(res.status).toBe(200)
  })

  // The plugin's other routes: an emailed code still signs a person in.
  it('still signs in with an emailed sign-in code', async () => {
    const auth = await getAuth()
    const otp = await auth.api.createVerificationOTP({ body: { email, type: 'sign-in' } })

    const res = await post('/sign-in/email-otp', { email, otp })

    expect(res.status).toBe(200)
    expect(
      await testDb.select({ id: session.id }).from(session).where(eq(session.userId, userId))
    ).toHaveLength(1)
  })

  it('still serves the request for a sign-in code', async () => {
    const res = await post('/email-otp/send-verification-otp', { email, type: 'sign-in' })

    expect(res.status).toBe(200)
  })

  // Address verification, which adding or changing a contact address relies on.
  it('still verifies an address with an emailed code', async () => {
    await testDb.update(user).set({ emailVerified: false }).where(eq(user.id, userId))
    const auth = await getAuth()
    const otp = await auth.api.createVerificationOTP({
      body: { email, type: 'email-verification' },
    })

    const res = await post('/email-otp/verify-email', { email, otp })

    expect(res.status).toBe(200)
    const [row] = await testDb
      .select({ verified: user.emailVerified })
      .from(user)
      .where(eq(user.id, userId))
    expect(row.verified).toBe(true)
  })

  // Closed to HTTP only: the account's address change still reaches its
  // handler in process, which is how `functions/contact-email.ts` calls it.
  it('still reaches the address-change handler in process', async () => {
    const auth = await getAuth()

    await expect(
      auth.api.requestEmailChangeEmailOTP({ body: { newEmail: 'new@example.com' } })
    ).rejects.toMatchObject({ status: 'UNAUTHORIZED' })
  })
})
