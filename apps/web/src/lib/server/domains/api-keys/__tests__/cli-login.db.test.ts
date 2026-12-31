// @vitest-environment node
import { afterAll, afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { apiKeys, eq, settings, verification, user, principal, session } from '@/lib/server/db'
import type { AuthContext } from '@/lib/server/functions/auth-helpers'
import type { PersonalKeyRequest } from '@/lib/shared/personal-key-request'
import { ALL_PERMISSIONS } from '@/lib/shared/permissions'

import { approveCliLogin, cliEndpoint, previewCliLogin } from '../cli-login'
import { personalKeysAllowed } from '../personal-key-issue'

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('@/lib/server/logger', async (original) => {
  const actual = await original<typeof import('@/lib/server/logger')>()
  return {
    ...actual,
    logger: new Proxy(actual.logger, {
      get(target, key) {
        if (key === 'child')
          return (fields: Record<string, unknown>) =>
            fields.component === 'cli-login' ? { warn } : target.child(fields)
        return Reflect.get(target, key)
      },
    }),
  }
})

const { currentSession, pausedSeat, rate, workspace } = vi.hoisted(() => ({
  currentSession: vi.fn(),
  pausedSeat: vi.fn(),
  rate: vi.fn(),
  workspace: vi.fn(),
}))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.seats', async (load) => ({
  ...(await load<typeof import('@/lib/server/domains/plan-limits/plan-limits.seats')>()),
  isPausedTeamSeat: pausedSeat,
}))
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
  incrementBucket: rate,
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
    requireSettingsCached: async () => {
      const current = await cached()
      return { ...current, id: workspace() ?? current.id }
    },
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
    pausedSeat.mockReset().mockResolvedValue(false)
    rate.mockReset().mockResolvedValue({ count: 1 })
    currentSession.mockReset()
    workspace.mockReset()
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
const anotherOrigin = 'http://127.0.0.1:4202/api/cli'
function invoke(input?: object, origin = url) {
  if (!input) return cliEndpoint(new Request(url))
  const body = JSON.stringify(input)
  return cliEndpoint(
    new Request(origin, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(body)),
      },
      body,
    })
  )
}

async function loginRequest(device?: string) {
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
  const started = await invoke({ action: 'begin', device })
  expect(started.status).toBe(200)
  const { userCode, deviceCode } = (await started.json()) as {
    userCode: string
    deviceCode: string
  }
  const approve = (
    actor: AuthContext = auth,
    origin = url,
    scopes: PersonalKeyRequest['scopes'] = ['read:feedback']
  ) =>
    approveCliLogin(new Request(origin), actor, userCode, {
      name: 'Reader',
      scopes,
      expiry: '30d',
    })
  return {
    sid,
    member,
    person,
    auth,
    approve,
    preview: (actor: AuthContext = auth, origin = url) =>
      previewCliLogin(new Request(origin), actor, userCode),
    collect: (origin = url) => invoke({ action: 'exchange', deviceCode }, origin),
  }
}
async function approvedRequest() {
  const login = await loginRequest()
  expect(await login.approve()).toEqual({ ok: true })
  expect(await login.approve()).toEqual({ ok: false, code: 'INVALID_CODE' })
  expect(await testDb.select({ id: apiKeys.id }).from(apiKeys)).toHaveLength(0)
  return login
}
async function expectNoKey() {
  expect(await testDb.select({ id: apiKeys.id }).from(apiKeys)).toEqual([])
}

describe.skipIf(!fixture.available)('CLI workspace login, transaction-scoped', () => {
  it.each([
    [undefined, null],
    ['  Studio laptop  ', 'Studio laptop'],
    ['\u0000\r\n\u202e<de\u200bsk>\u2066\u2069\u200f\u061c\u0085\u2028 ', '<desk>'],
    [' \u202e\t ', null],
    ['  ' + 'a'.repeat(60) + '  ', 'a'.repeat(60)],
    ['📱'.repeat(60), '📱'.repeat(60)],
  ])('shows the pending request time and cleaned device for %j', async (device, expected) => {
    const { preview, approve, collect } = await loginRequest(device)
    const [pending] = await testDb.select().from(verification)
    expect(await preview()).toEqual({
      ok: true,
      device: expected,
      startedAt: pending.createdAt.toISOString(),
    })
    expect((await collect()).status).toBe(202)
    await expectNoKey()
    expect(await approve()).toEqual({ ok: true })
    expect(await preview()).toEqual({ ok: false, code: 'INVALID_CODE' })
    expect((await collect()).status).toBe(200)
    const [key] = await testDb.select().from(apiKeys)
    expect(key.name).toBe('Reader')
  })

  it.each(['a'.repeat(61), 12])(
    'refuses invalid device %j before saving a request',
    async (device) => {
      expect((await invoke({ action: 'begin', device })).status).toBe(400)
      expect(await testDb.select().from(verification)).toEqual([])
    }
  )

  it('limits previews to a live request in the same dashboard and workspace', async () => {
    const { preview, auth } = await loginRequest('Desk')
    const invalid = { ok: false, code: 'INVALID_CODE' }
    expect(await preview({ ...auth, scope: 'portal' })).toEqual(invalid)
    expect(await preview(auth, anotherOrigin)).toEqual(invalid)
    expect(
      await preview({ ...auth, settings: { ...auth.settings, id: createId('workspace') } })
    ).toEqual(invalid)
    rate.mockResolvedValueOnce({ count: 13 })
    expect(await preview()).toEqual({ ok: false, code: 'RATE_LIMITED' })
    const [request] = await testDb.select().from(verification)
    await testDb
      .update(verification)
      .set({ expiresAt: new Date(0) })
      .where(eq(verification.id, request.id))
    expect(await preview()).toEqual(invalid)
  })

  it('records only the error class on an unexpected service failure', async () => {
    warn.mockClear()
    rate.mockRejectedValueOnce(new TypeError('synthetic internal detail'))
    const response = await invoke({ action: 'begin' })
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'login_unavailable' })
    expect(warn.mock.calls).toEqual([[{ error_class: 'TypeError' }, 'CLI login unavailable']])
  })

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

  it('keeps a pending approval bound to the original workspace and local port', async () => {
    const { approve, auth, collect } = await loginRequest()
    const otherId = createId('workspace')
    expect((await collect(anotherOrigin)).status).toBe(410)
    workspace.mockReturnValueOnce(otherId)
    expect((await collect()).status).toBe(410)
    expect(await approve(auth, anotherOrigin)).toEqual({ ok: false, code: 'INVALID_CODE' })
    expect(await approve({ ...auth, settings: { ...auth.settings, id: otherId } })).toEqual({
      ok: false,
      code: 'INVALID_CODE',
    })
    expect((await collect()).status).toBe(202)
    expect(await approve()).toEqual({ ok: true })
    await expectNoKey()
    expect((await collect()).status).toBe(200)
  })
  it.each(['origin', 'workspace'] as const)(
    'does not issue after the %s changes between approval and collection',
    async (change) => {
      const { collect } = await approvedRequest()
      if (change === 'workspace') workspace.mockReturnValueOnce(createId('workspace'))
      expect((await collect(change === 'origin' ? anotherOrigin : url)).status).toBe(410)
      await expectNoKey()
    }
  )
  it('declines approval after the request expires', async () => {
    const { approve, collect } = await loginRequest()
    const [pending] = await testDb.select({ id: verification.id }).from(verification)
    await testDb
      .update(verification)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(verification.id, pending!.id))
    expect(await approve()).toEqual({ ok: false, code: 'INVALID_CODE' })
    expect((await collect()).status).toBe(410)
    await expectNoKey()
  })
  it('refuses an expired approval even when the dashboard session is still valid', async () => {
    const { collect } = await approvedRequest()
    const [approved] = await testDb.select({ id: verification.id }).from(verification)
    await testDb
      .update(verification)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(verification.id, approved!.id))
    expect((await collect()).status).toBe(410)
    await expectNoKey()
  })
  it('limits login starts to ten per minute', async () => {
    const counts = new Map<string, number>()
    rate.mockImplementation(async ({ key }: { key: string }) => {
      const count = (counts.get(key) ?? 0) + 1
      counts.set(key, count)
      return { count }
    })
    for (let n = 0; n < 10; n++) expect((await invoke({ action: 'begin' })).status).toBe(200)
    const res = await invoke({ action: 'begin' })
    expect(res.status).toBe(429)
    expect(await res.json()).toEqual({ error: 'rate_limited' })
    expect(rate).toHaveBeenCalledWith({
      key: expect.stringMatching(/^cli:login:begin:/),
      windowSeconds: 60,
    })
    expect(await testDb.select({ id: verification.id }).from(verification)).toHaveLength(10)
    await expectNoKey()
  })
  it('retains the first grant when an already approved code is submitted with a different scope', async () => {
    const { approve, auth, collect } = await loginRequest()
    expect(await approve()).toEqual({ ok: true })
    expect(await approve(auth, url, ['read:chat'])).toEqual({ ok: false, code: 'INVALID_CODE' })
    expect((await collect()).status).toBe(200)
    expect(await testDb.select({ scopes: apiKeys.scopes }).from(apiKeys)).toEqual([
      { scopes: JSON.stringify(['read:feedback']) },
    ])
  })
  it('requires a dashboard request and the same signed-in dashboard user', async () => {
    const { approve, auth, sid, person } = await loginRequest()
    expect(await approve({ ...auth, scope: 'portal' })).toEqual({ ok: false, code: 'INVALID_CODE' })
    currentSession.mockResolvedValueOnce({ session: { id: sid, scope: 'widget' }, user: person })
    expect(await approve()).toEqual({ ok: false, code: 'INVALID_CODE' })
    currentSession.mockResolvedValueOnce({
      session: { id: sid, scope: 'dashboard' },
      user: { ...person, id: createId('user') },
    })
    expect(await approve()).toEqual({ ok: false, code: 'INVALID_CODE' })
    expect(await approve()).toEqual({ ok: true })
    await expectNoKey()
  })
  it('applies the approval rate limit and leaves a valid request pending', async () => {
    const { approve, collect } = await loginRequest()
    rate.mockResolvedValueOnce({ count: 13 })
    expect(await approve()).toEqual({ ok: false, code: 'RATE_LIMITED' })
    expect((await collect()).status).toBe(202)
    rate.mockResolvedValueOnce({ count: 12 })
    expect(await approve()).toEqual({ ok: true })
    await expectNoKey()
  })
  it('checks live policy before the browser reports approval', async () => {
    const { approve, collect } = await loginRequest()
    await testDb
      .update(settings)
      .set({ developerConfig: JSON.stringify({ personalApiKeysEnabled: false }) })
      .where(eq(settings.id, id))
    expect(await approve()).toEqual({ ok: false, code: 'POLICY_OFF' })
    expect((await collect()).status).toBe(202)
    await expectNoKey()
  })
  it.each(['read:exports', 'write:exports', 'read:access', 'write:access'] as const)(
    'requires matching teammate permissions before approving %s',
    async (scope) => {
      const { auth, approve, collect } = await loginRequest()
      expect(await approve({ ...auth, permissions: [] }, url, [scope])).toEqual({
        ok: false,
        code: 'INVALID',
      })
      expect((await collect()).status).toBe(202)
      expect(await approve(auth, url, [scope])).toEqual({ ok: true })
      await expectNoKey()
    }
  )
  it.each(['expired', 'portal', 'principal changed', 'paused', 'workspace changed'] as const)(
    'rechecks the approving teammate before issuance when %s',
    async (change) => {
      const { member, sid, collect } = await approvedRequest()
      if (change === 'expired')
        await testDb
          .update(session)
          .set({ expiresAt: new Date(Date.now() - 1000) })
          .where(eq(session.id, sid))
      if (change === 'portal')
        await testDb.update(session).set({ scope: 'portal' }).where(eq(session.id, sid))
      if (change === 'principal changed')
        await testDb
          .update(principal)
          .set({ id: createId('principal') })
          .where(eq(principal.id, member.id))
      if (change === 'paused') pausedSeat.mockResolvedValueOnce(true)
      if (change === 'workspace changed')
        workspace.mockReturnValueOnce(id).mockReturnValueOnce(createId('workspace'))
      expect((await collect()).status).toBe(403)
      await expectNoKey()
    }
  )
  it('ends the exchange before checking a seat when a teammate has left', async () => {
    const { member, collect } = await approvedRequest()
    await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, member.id))
    expect((await collect()).status).toBe(403)
    expect(pausedSeat).not.toHaveBeenCalled()
    await expectNoKey()
  })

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
