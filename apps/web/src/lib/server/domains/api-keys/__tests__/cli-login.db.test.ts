import { afterAll, afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { apiKeys, eq, settings, verification, user, principal, session } from '@/lib/server/db'
import type { AuthContext } from '@/lib/server/functions/auth-helpers'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'

import { approveCliLogin, cliEndpoint } from '../cli-login'
import { personalKeysAllowed } from '../personal-key-issue'

const currentSession = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/auth/request-session', async (actual) => ({
  ...(await actual<typeof import('@/lib/server/auth/request-session')>()),
  getRequestSession: currentSession,
}))

vi.mock('@/lib/server/db', async (actual) => ({
  ...(await actual<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
// Keep rate and request caches out of transaction-scoped tests. The browser
// suite exercises both caches with the built server and real sign-in.
vi.mock('@/lib/server/utils/rate-bucket', () => ({
  incrementBucket: vi.fn(async () => ({ count: 1 })),
}))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({ getClientIp: () => '127.0.0.1' }))
vi.mock('@/lib/server/domains/settings/settings.helpers', async (load) => {
  const helpers = await load<typeof import('@/lib/server/domains/settings/settings.helpers')>()
  // Keep an older, enabled policy in the cache until the test ends.
  const cached = async () => ({
    ...(await helpers.requireSettings()),
    developerConfig: JSON.stringify({ personalApiKeysEnabled: true }),
  })
  return {
    ...helpers,
    requireSettingsCached: cached,
    readSettingsRow: (freshness?: string) =>
      freshness === 'fresh' ? helpers.requireSettings() : cached(),
  }
})
const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: verification.id }).from(verification).limit(0)
  },
})
const id = createId('workspace')
if (fixture.available) {
  beforeEach(async () => {
    await fixture.begin()
    await testDb.insert(settings).values({
      id,
      name: 'Local pairing',
      slug: 'local-pairing',
      metadata: '{}',
      createdAt: new Date(),
    })
  })
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())
}
const url = 'http://127.0.0.1:4201/api/cli'
function invoke(input?: object) {
  if (!input) return cliEndpoint(new Request(url))
  const body = JSON.stringify(input)
  return cliEndpoint(
    new Request(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
      },
      body,
    })
  )
}

async function approvedRequest() {
  const person = { id: createId('user'), email: 'login@example.test', name: 'Maya', image: null }
  const member = { id: createId('principal'), type: 'user', role: 'admin' } as const
  const sid = 'dashboard-' + person.id
  await testDb.insert(user).values(person)
  await testDb.insert(principal).values({ ...member, userId: person.id, createdAt: new Date() })
  await testDb.insert(session).values({
    id: sid,
    scope: 'dashboard',
    token: 'session-' + sid,
    userId: person.id,
    updatedAt: new Date(),
    expiresAt: new Date(Date.now() + 300_000),
  })
  currentSession.mockResolvedValue({ session: { id: sid, scope: 'dashboard' }, user: person })
  const auth: AuthContext = {
    principal: member,
    user: person,
    permissions: [...ALL_PERMISSIONS],
    scope: 'dashboard',
    settings: { id, name: 'Local pairing', slug: 'local-pairing', logoKey: null },
  }
  const started = await invoke({ action: 'begin' })
  expect(started.status).toBe(200)
  const { userCode, deviceCode } = (await started.json()) as {
    userCode: string
    deviceCode: string
  }
  const approve = () =>
    approveCliLogin(new Request(url), auth, userCode, {
      name: 'Reader',
      scopes: ['read:feedback'],
      expiry: '30d',
    })
  expect(await approve()).toBe(true)
  expect(await approve()).toBe(false)
  expect(await testDb.select({ id: apiKeys.id }).from(apiKeys)).toHaveLength(0)
  return { sid, member, collect: () => invoke({ action: 'exchange', deviceCode }) }
}

describe.skipIf(!fixture.available)('CLI workspace login, transaction-scoped', () => {
  it('issues one scoped personal key at collection and consumes the approved request', async () => {
    const { member, collect } = await approvedRequest()
    const issued = await collect()
    expect(issued.status).toBe(200)
    const result = (await issued.json()) as { status: string; key: string; workspaceId: string }
    expect(result.status).toBe('approved')
    expect(result.workspaceId).toBe(id)
    expect(Boolean(result.key)).toBe(true)
    expect((await collect()).status).toBe(410)
    expect(
      await testDb
        .select({ kind: apiKeys.kind, creator: apiKeys.createdById, scopes: apiKeys.scopes })
        .from(apiKeys)
    ).toEqual([{ kind: 'personal', creator: member.id, scopes: JSON.stringify(['read:feedback']) }])
    expect(await testDb.select().from(verification)).toHaveLength(0)
  })

  it.each(['signed out', 'left team', 'policy disabled'])(
    'rechecks approval at collection when %s',
    async (change) => {
      const { member, sid, collect } = await approvedRequest()
      if (change === 'signed out') await testDb.delete(session).where(eq(session.id, sid))
      if (change === 'left team')
        await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, member.id))
      if (change === 'policy disabled')
        await testDb
          .update(settings)
          .set({ developerConfig: JSON.stringify({ personalApiKeysEnabled: false }) })
          .where(eq(settings.id, id))
      expect((await collect()).status).toBe(403)
      expect(await testDb.select({ id: apiKeys.id }).from(apiKeys)).toHaveLength(0)
    }
  )

  it('reports only deployment metadata before login and keeps operator setup off on dedicated Cloud', async () => {
    const local = await invoke()
    expect(local.status).toBe(200)
    expect(local.headers.get('cache-control')).toBe('no-store')
    expect(await local.json()).toEqual({
      protocol: 1,
      hosting: 'self-hosted',
      deviceLogin: true,
      operatorSetup: true,
    })
    await testDb
      .update(settings)
      .set({ cloud: { enabled: true } })
      .where(eq(settings.id, id))
    expect(await (await invoke()).json()).toEqual({
      protocol: 1,
      hosting: 'cloud',
      deviceLogin: true,
      operatorSetup: false,
    })
  })
  it('reflects a policy change immediately and leaves the verification table alone when disabled', async () => {
    expect(await personalKeysAllowed()).toBe(true)
    await testDb
      .update(settings)
      .set({ developerConfig: JSON.stringify({ personalApiKeysEnabled: false }) })
      .where(eq(settings.id, id))
    expect(await personalKeysAllowed()).toBe(false)
    expect(await (await invoke()).json()).toMatchObject({ deviceLogin: false })
    expect((await invoke({ action: 'begin' })).status).toBe(403)
    expect(await testDb.select().from(verification)).toHaveLength(0)
  })
  it('an abandoned request expires without creating a key and the next request clears old grants', async () => {
    const started = await invoke({ action: 'begin' })
    expect(started.status).toBe(200)
    const grant = (await started.json()) as {
      deviceCode: string
      userCode: string
      expiresIn: number
    }
    expect(grant.expiresIn).toBe(300)
    expect(grant.userCode.length).toBe(11)
    const entries = await testDb.select().from(verification)
    expect(entries).toHaveLength(1)
    const raw = JSON.stringify(entries)
    expect(raw.includes(grant.deviceCode)).toBe(false)
    expect(raw.includes(grant.userCode.replace('-', ''))).toBe(false)
    const collect = () => invoke({ action: 'exchange', deviceCode: grant.deviceCode })
    const pending = await collect()
    expect(pending.status).toBe(202)
    expect(await pending.json()).toEqual({ status: 'pending' })
    await testDb
      .update(verification)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(verification.id, entries[0]!.id))
    expect((await collect()).status).toBe(410)
    expect((await invoke({ action: 'begin' })).status).toBe(200)
    const remaining = await testDb.select().from(verification)
    expect(remaining).toHaveLength(1)
    expect(remaining[0]!.id).not.toBe(entries[0]!.id)
    expect(await testDb.select().from(apiKeys)).toHaveLength(0)
  })
})
