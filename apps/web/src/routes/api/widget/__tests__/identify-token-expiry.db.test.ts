/**
 * Real-DB coverage for what POST /api/widget/identify does with a token's
 * expiry. The token is signed here as a host app signs it and verified by the
 * real verifier; only the workspace's stored settings are stood in for.
 *
 * - A token with a sound `exp` identifies and records nothing.
 * - A token with no `exp`, or one more than a day ahead, identifies on a
 *   workspace without the rule, is recorded, and is logged when recorded.
 * - A token with no `exp` is refused on a workspace that requires an expiry.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'crypto'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { eq, principal, user } from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const SECRET = 'identify-token-expiry-secret'

const widget = vi.hoisted(() => ({
  config: { enabled: true } as Record<string, unknown>,
  record: vi.fn(async (_kind: string) => true),
}))

const logSpies = vi.hoisted(() => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}))
vi.mock('@/lib/server/logger', () => {
  const child = () => ({ ...logSpies, child })
  return { logger: { ...logSpies, child }, createLogger: () => ({ ...logSpies, child }) }
})

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))

vi.mock('@/lib/server/domains/settings/settings.widget', () => ({
  getWidgetConfig: vi.fn(async () => widget.config),
  getWidgetSecret: vi.fn(async () => 'identify-token-expiry-secret'),
}))

vi.mock('@/lib/server/domains/settings/widget-token-expiry', () => ({
  recordTokenExpiryWarning: (kind: string) => widget.record(kind),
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
    await db.select({ id: user.id, ext: user.externalId }).from(user).limit(0)
    await db.select({ id: principal.id }).from(principal).limit(0)
  },
})

type RouteOpts = {
  server: { handlers: { POST: (args: { request: Request }) => Promise<Response> } }
}
const { POST } = (Route as unknown as { options: RouteOpts }).options.server.handlers

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
const nowSeconds = () => Math.floor(Date.now() / 1000)

/** Sign exactly the claims given: nothing is added, so a missing `exp` stays missing. */
function sign(claims: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url')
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

function person(): { sub: string; email: string } {
  const id = suffix()
  return { sub: `ext-${id}`, email: `person-${id}@example.com` }
}

async function exists(email: string): Promise<boolean> {
  const rows = await testDb.select({ id: user.id }).from(user).where(eq(user.email, email))
  return rows.length > 0
}

describe.skipIf(!fixture.available)('widget identify token expiry (real DB, rolled back)', () => {
  beforeEach(async () => {
    await fixture.begin()
    vi.clearAllMocks()
    widget.config = { enabled: true }
    widget.record.mockResolvedValue(true)
  })
  afterEach(fixture.rollback)
  afterAll(fixture.close)

  describe('a workspace without the rule', () => {
    it('identifies a token with a sound exp and records nothing', async () => {
      const who = person()
      const res = await identify({ ...who, exp: nowSeconds() + 300 })
      expect(res.status).toBe(200)
      expect(await exists(who.email)).toBe(true)
      expect(widget.record).not.toHaveBeenCalled()
      expect(logSpies.warn).not.toHaveBeenCalled()
    })

    it('identifies a token with no exp, records it and logs a warning', async () => {
      const who = person()
      const res = await identify(who)
      expect(res.status).toBe(200)
      expect(await exists(who.email)).toBe(true)
      expect(widget.record).toHaveBeenCalledExactlyOnceWith('missing')
      expect(logSpies.warn).toHaveBeenCalledExactlyOnceWith(
        { token_expiry: 'missing' },
        expect.stringContaining('no exp claim')
      )
    })

    it('identifies a token with an exp in milliseconds, records it and names the unit', async () => {
      const who = person()
      const res = await identify({ ...who, exp: (nowSeconds() + 300) * 1000 })
      expect(res.status).toBe(200)
      expect(widget.record).toHaveBeenCalledExactlyOnceWith('too_long')
      expect(logSpies.warn).toHaveBeenCalledExactlyOnceWith(
        { token_expiry: 'too_long' },
        expect.stringContaining('seconds, not milliseconds')
      )
    })

    it('does not log again while the last record is still fresh', async () => {
      widget.record.mockResolvedValue(false)
      const res = await identify(person())
      expect(res.status).toBe(200)
      expect(widget.record).toHaveBeenCalledOnce()
      expect(logSpies.warn).not.toHaveBeenCalled()
    })

    it('still identifies when the record cannot be written', async () => {
      widget.record.mockRejectedValue(new Error('database is read-only'))
      const who = person()
      const res = await identify(who)
      expect(res.status).toBe(200)
      expect(await exists(who.email)).toBe(true)
    })

    it('still refuses a token past its exp', async () => {
      const res = await identify({ ...person(), exp: nowSeconds() - 60 })
      expect(res.status).toBe(403)
    })
  })

  describe('a workspace that requires an expiry', () => {
    beforeEach(() => {
      widget.config = { enabled: true, requireTokenExpiry: true }
    })

    it('refuses a token with no exp and says what is needed', async () => {
      const who = person()
      const res = await identify(who)
      expect(res.status).toBe(403)
      const body = (await res.json()) as { error: { code: string; message: string } }
      expect(body.error.code).toBe('TOKEN_INVALID')
      expect(body.error.message).toContain('exp')
      expect(body.error.message).toContain('seconds')
      expect(await exists(who.email)).toBe(false)
      expect(widget.record).not.toHaveBeenCalled()
    })

    it('identifies a token with a sound exp', async () => {
      const who = person()
      const res = await identify({ ...who, exp: nowSeconds() + 300 })
      expect(res.status).toBe(200)
      expect(await exists(who.email)).toBe(true)
    })

    it('identifies a token with an exp too far ahead, and records it', async () => {
      const who = person()
      const res = await identify({ ...who, exp: nowSeconds() + 7 * 24 * 60 * 60 })
      expect(res.status).toBe(200)
      expect(widget.record).toHaveBeenCalledExactlyOnceWith('too_long')
    })
  })
})
