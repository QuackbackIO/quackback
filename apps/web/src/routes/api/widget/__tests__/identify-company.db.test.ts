/**
 * The optional `company` claim of a widget identify: the company is found by
 * its external ID or created, and the identified person is linked to it. Real
 * route handler, real company service, real database.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHmac } from 'crypto'
import { createId, type SegmentId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  companies,
  companyAttributeDefinitions,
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

const SECRET = 'identify-company-secret'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/settings/settings.widget', () => ({
  getWidgetConfig: vi.fn(async () => ({ enabled: true })),
  getWidgetSecret: vi.fn(async () => 'identify-company-secret'),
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

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id, ext: user.externalId }).from(user).limit(0)
    await db.select({ id: principal.testOwnerPrincipalId }).from(principal).limit(0)
    await db.select({ id: companies.id }).from(companies).limit(0)
    await db
      .select({ key: companyAttributeDefinitions.key })
      .from(companyAttributeDefinitions)
      .limit(0)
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

async function identify(claims: Record<string, unknown>): Promise<void> {
  const res = await POST({
    request: new Request('http://test/api/widget/identify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ssoToken: sign(claims) }),
    }),
  })
  expect(res.status, await res.clone().text()).toBe(200)
}

const suffix = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`

function person() {
  const sub = `sub-${suffix()}`
  return { sub, email: `${sub}@example.com` }
}

async function personRow(email: string) {
  const [row] = await testDb
    .select({ id: principal.id, companyId: principal.companyId, metadata: user.metadata })
    .from(principal)
    .innerJoin(user, eq(user.id, principal.userId))
    .where(eq(user.email, email))
  return row
}

function companiesWithExternalId(externalId: string) {
  return testDb.select().from(companies).where(eq(companies.externalId, externalId))
}

describe.skipIf(!fixture.available)('widget identify with a company claim', () => {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())

  it('creates the company once and links everyone who carries its id', async () => {
    const id = `acct-${suffix()}`
    const first = person()
    const second = person()
    const company = { id, name: 'Example Ltd', plan: 'Scale' }

    await identify({ ...first, company })
    await identify({ ...second, company })

    const rows = await companiesWithExternalId(id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ name: 'Example Ltd', plan: 'Scale', source: 'api' })
    expect((await personRow(first.email)).companyId).toBe(rows[0].id)
    expect((await personRow(second.email)).companyId).toBe(rows[0].id)
  })

  it('updates name, plan and defined attributes, and keeps what the claim leaves out', async () => {
    await testDb.insert(companyAttributeDefinitions).values([
      { key: 'seats', label: 'Seats', type: 'number' },
      { key: 'region', label: 'Region', type: 'string' },
    ])
    const id = `acct-${suffix()}`
    const who = person()

    await identify({
      ...who,
      company: {
        id,
        name: 'Old name',
        plan: 'Free',
        attributes: { seats: '5', region: 'eu', undefined_key: 'x' },
      },
    })
    expect((await companiesWithExternalId(id))[0].customAttributes).toEqual({
      seats: 5,
      region: 'eu',
    })

    await identify({ ...who, company: { id, name: 'New name', attributes: { seats: 25 } } })
    expect((await companiesWithExternalId(id))[0]).toMatchObject({
      name: 'New name',
      plan: 'Free',
      customAttributes: { seats: 25, region: 'eu' },
    })

    await identify({
      ...who,
      company: { id, name: 'New name', plan: null, attributes: { region: null } },
    })
    expect((await companiesWithExternalId(id))[0]).toMatchObject({
      plan: null,
      customAttributes: { seats: 25 },
    })
  })

  it('moves the person when the claim names another company', async () => {
    const who = person()
    const second = `acct-${suffix()}`
    await identify({ ...who, company: { id: `acct-${suffix()}`, name: 'One' } })
    await identify({ ...who, company: { id: second, name: 'Two' } })

    expect((await personRow(who.email)).companyId).toBe(
      (await companiesWithExternalId(second))[0].id
    )
  })

  it('leaves the link alone when the token has no company claim', async () => {
    const who = person()
    await identify({ ...who, company: { id: `acct-${suffix()}`, name: 'Kept' } })
    const linked = (await personRow(who.email)).companyId
    expect(linked).not.toBeNull()

    await identify(who)
    expect((await personRow(who.email)).companyId).toBe(linked)
  })

  it('does not store the claim as a person attribute', async () => {
    await testDb
      .insert(userAttributeDefinitions)
      .values({ key: 'company', label: 'Company', type: 'string' })
    const who = person()

    await identify({ ...who, company: { id: `acct-${suffix()}`, name: 'Example Ltd' } })
    expect((await personRow(who.email)).metadata).toBeNull()
  })

  it('keeps a plain text `company` claim as a person attribute', async () => {
    await testDb
      .insert(userAttributeDefinitions)
      .values({ key: 'company', label: 'Company', type: 'string' })
    const who = person()

    await identify({ ...who, company: 'Example Ltd' })
    const row = await personRow(who.email)
    expect(JSON.parse(row.metadata ?? '{}')).toEqual({ company: 'Example Ltd' })
    expect(row.companyId).toBeNull()
  })

  it.each([
    ['no id', { name: 'Example Ltd' }],
    ['no name', { id: 'ID' }],
    ['a numeric id', { id: 7, name: 'Example Ltd' }],
    ['a blank name', { id: 'ID', name: '   ' }],
    ['an over-long name', { id: 'ID', name: 'x'.repeat(201) }],
    ['a non-text plan', { id: 'ID', name: 'Example Ltd', plan: 3 }],
    ['attributes that are not an object', { id: 'ID', name: 'Example Ltd', attributes: [1] }],
  ])('signs the person in and ignores a claim with %s', async (_label, claim) => {
    const id = `acct-${suffix()}`
    const who = person()
    const company = 'id' in claim && claim.id === 'ID' ? { ...claim, id } : claim

    await identify({ ...who, company })

    expect((await personRow(who.email)).companyId).toBeNull()
    expect(await companiesWithExternalId(id)).toHaveLength(0)
  })

  it('applies a company plan segment on the identify that changes the plan', async () => {
    const plan = `scale-${suffix()}`
    const segmentId = createId('segment') as SegmentId
    await testDb.insert(segments).values({
      id: segmentId,
      name: plan,
      slug: plan,
      type: 'dynamic',
      rules: {
        match: 'all',
        conditions: [{ attribute: 'company_plan', operator: 'eq', value: plan }],
      },
    })
    const who = person()
    const id = `acct-${suffix()}`
    const inSegment = async () =>
      (
        await testDb
          .select({ segmentId: userSegments.segmentId })
          .from(userSegments)
          .where(eq(userSegments.principalId, (await personRow(who.email)).id))
      ).some((r) => r.segmentId === segmentId)

    await identify({ ...who, company: { id, name: 'Example Ltd', plan: 'free' } })
    expect(await inSegment()).toBe(false)

    await identify({ ...who, company: { id, name: 'Example Ltd', plan } })
    expect(await inSegment()).toBe(true)
  })

  it('does not link a teammate', async () => {
    const who = person()
    await identify(who)
    await testDb
      .update(principal)
      .set({ role: 'member' })
      .where(eq(principal.id, (await personRow(who.email)).id))
    const id = `acct-${suffix()}`

    await identify({ ...who, company: { id, name: 'Example Ltd' } })

    expect((await personRow(who.email)).companyId).toBeNull()
    expect(await companiesWithExternalId(id)).toHaveLength(0)
  })
})
