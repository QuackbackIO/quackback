/**
 * A widget identify whose signed token carries a new plan moves the person
 * between dynamic segments before it answers, so the session it returns
 * already sees what the new plan's segment opens. Real route handler, real
 * re-evaluation, real database. A segment claimed by slug stays claimed when
 * the segment is renamed, and a slug that matches no segment is logged.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'crypto'
import { createId, type SegmentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  principal,
  segments,
  user,
  userAttributeDefinitions,
  userSegments,
} from '@/lib/server/db'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const SECRET = 'identify-segments-secret'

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
vi.mock('@/lib/server/events/segment-scheduler', () => ({
  removeSegmentEvaluationSchedule: vi.fn(async () => undefined),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/settings/settings.widget', () => ({
  getWidgetConfig: vi.fn(async () => ({ enabled: true })),
  getWidgetSecret: vi.fn(async () => 'identify-segments-secret'),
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
vi.mock('@/lib/server/integrations/user-sync-notify', () => ({
  notifyUserSyncIntegrations: vi.fn(async () => {}),
}))

import { Route } from '../identify'
import { updateSegment } from '@/lib/server/domains/segments/segment.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id, ext: user.externalId }).from(user).limit(0)
    await db.select({ id: principal.testOwnerPrincipalId }).from(principal).limit(0)
    await db.select({ id: segments.id }).from(segments).limit(0)
    await db.select({ key: userAttributeDefinitions.key }).from(userAttributeDefinitions).limit(0)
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

async function identify(claims: Record<string, unknown>): Promise<Response> {
  const res = await POST({
    request: new Request('http://test/api/widget/identify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ssoToken: sign(claims) }),
    }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
  return res
}

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

async function inSegment(email: string, segmentId: SegmentId): Promise<boolean> {
  const rows = await testDb
    .select({ segmentId: userSegments.segmentId })
    .from(userSegments)
    .innerJoin(principal, eq(principal.id, userSegments.principalId))
    .innerJoin(user, eq(user.id, principal.userId))
    .where(eq(user.email, email))
  return rows.some((r) => r.segmentId === segmentId)
}

describe.skipIf(!fixture.available)('widget identify and segments', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('a plan change in the signed token takes effect on that identify', async () => {
    await testDb
      .insert(userAttributeDefinitions)
      .values({ key: 'plan', label: 'Plan', type: 'string' })
    const plan = `pro-${suffix()}`
    const pro = createId('segment') as SegmentId
    await testDb.insert(segments).values({
      id: pro,
      name: `Pro ${plan}`,
      slug: `pro-${plan}`,
      type: 'dynamic',
      rules: { match: 'all', conditions: [{ attribute: 'plan', operator: 'eq', value: plan }] },
    })
    const sub = `sub-${suffix()}`
    const email = `${sub}@example.com`

    await identify({ sub, email, name: 'Wren', plan: 'free' })
    expect(await inSegment(email, pro)).toBe(false)

    await identify({ sub, email, plan })
    expect(await inSegment(email, pro)).toBe(true)

    await identify({ sub, email, plan: 'free' })
    expect(await inSegment(email, pro)).toBe(false)
  })

  it('keeps a membership claimed by slug after the segment is renamed and edited', async () => {
    const slug = `acme-${suffix()}`
    const acme = createId('segment') as SegmentId
    await testDb.insert(segments).values({ id: acme, name: 'Acme', slug, type: 'manual' })
    const sub = `sub-${suffix()}`
    const email = `${sub}@example.com`

    await identify({ sub, email, segments: [slug] })
    expect(await inSegment(email, acme)).toBe(true)

    await updateSegment(acme, { name: 'Acme Corporation' })
    await updateSegment(acme, { name: 'Acme Corporation', description: 'Tenant' })
    await identify({ sub, email, segments: [slug] })
    expect(await inSegment(email, acme)).toBe(true)
  })

  it('warns about claimed slugs that match no segment', async () => {
    const known = `acme-${suffix()}`
    await testDb
      .insert(segments)
      .values({ id: createId('segment') as SegmentId, name: 'Acme', slug: known, type: 'manual' })
    const unknown = `globex-${suffix()}`
    const sub = `sub-${suffix()}`
    logSpies.warn.mockClear()

    await identify({ sub, email: `${sub}@example.com`, segments: [known, unknown] })

    expect(logSpies.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        unknown_slugs: [unknown],
        unknown_slug_count: 1,
        principal_id: expect.any(String),
      }),
      expect.any(String)
    )
  })

  it('logs a bounded sample of a long list of unknown slugs', async () => {
    const unknown = Array.from({ length: 30 }, (_, i) => `ghost-${i}-${suffix()}${'x'.repeat(200)}`)
    const sub = `sub-${suffix()}`
    logSpies.warn.mockClear()

    await identify({ sub, email: `${sub}@example.com`, segments: unknown })

    const call = logSpies.warn.mock.calls.find(
      ([, msg]) => msg === 'widget identify claimed unknown segment slugs'
    )
    expect(call?.[0]).toMatchObject({ unknown_slug_count: 30 })
    const logged = (call?.[0] as { unknown_slugs: string[] }).unknown_slugs
    expect(logged).toHaveLength(20)
    expect(logged.every((slug) => slug.length <= 100)).toBe(true)
  })
})
