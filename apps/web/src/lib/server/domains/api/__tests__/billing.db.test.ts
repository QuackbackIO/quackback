/**
 * Exercise the HTTP handlers with real personal keys, live permissions and
 * the Postgres-backed review store. No checkout or trial can leave this test.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { resetConfig } from '@/lib/server/config'
import { apiKeys, eq, principal, sql, user } from '@/lib/server/db'
import { kvGet, kvSet } from '@/lib/server/kv/pg-kv'
import { ControlPlaneUnavailableError } from '@/lib/server/control-plane/client'
import { createApiKey } from '@/lib/server/domains/api-keys/api-key.service'
import type { BillingConfirmation } from '@/lib/server/domains/api/billing-contract'
import { Route as Billing } from '@/routes/api/v1/billing/index'
import { Route as Preview } from '@/routes/api/v1/billing/reviews/index'
import { Route as Status } from '@/routes/api/v1/billing/reviews/$reviewId'
import { Route as Change } from '@/routes/api/v1/billing/changes'
import { Route as Invoices } from '@/routes/api/v1/billing/invoices'
import { Route as Plans } from '@/routes/api/v1/billing/plans'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 100 }),
  getClientIp: () => '127.0.0.1',
}))
const cloud = vi.hoisted(() => vi.fn())
const remote = vi.hoisted(() => ({
  catalogue: vi.fn(),
  checkout: vi.fn(),
  trial: vi.fn(),
  invoices: vi.fn(),
}))
vi.mock('@/lib/server/control-plane/client', async (original) => ({
  ...(await original<typeof import('@/lib/server/control-plane/client')>()),
  fetchBillingCatalogue: remote.catalogue,
  fetchBillingInvoices: remote.invoices,
  createHostedBillingSession: remote.checkout,
  startWorkspaceTrial: remote.trial,
}))
vi.mock('@/lib/server/domains/settings/cloud/cloud.service', () => ({
  getCloudConfig: cloud,
}))
vi.mock('@/lib/server/domains/api/identity', () => ({ apiWorkspaceId: async () => workspaceId }))
vi.mock('../../billing/projection-overview', () => ({
  getBillingProjectionOverview: async () => ({
    plan: 'free',
    status: null,
    trialActive: false,
    trialExpiresAt: null,
    cancellationAt: null,
    renewalAt: null,
    canUpgrade: true,
    canManageBilling: true,
    hideBranding: false,
  }),
}))

const fixture = await createDbTestFixture()
const workspaceId = createId('workspace')
const creator = createId('principal') as PrincipalId
const selection = { action: 'upgrade', planId: 'pro', billingPeriod: 'monthly' }
const order = { workspaceId, selection }
const changesOff = {
  status: 409,
  body: {
    error: {
      code: 'BILLING_CHANGES_OFF',
      message:
        'Subscription changes through the API are off. Open Plan & billing in your workspace settings.',
    },
  },
}
const privateLink = 'https://example.org/private-one-use-link'
const catalogue = (price = 3600) => ({
  version: 1,
  currency: 'usd',
  trialDays: 10,
  plans: [
    {
      id: 'pro',
      name: 'Pro',
      priceMonthlyCents: price,
      priceYearlyCents: 36000,
      billedPer: 'workspace',
    },
  ],
})
let owner: Awaited<ReturnType<typeof createApiKey>>

async function call(route: unknown, body?: unknown, token = owner.plainTextKey, reviewId = '') {
  const method = body === undefined ? 'GET' : 'POST'
  const request = new Request('https://example.org/api/v1/billing', {
    method,
    headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  type Handler = (ctx: { request: Request; params: { reviewId: string } }) => Promise<Response>
  const { handlers } = (route as { options: { server: { handlers: Record<string, Handler> } } })
    .options.server
  const response = await handlers[method]({ request, params: { reviewId } })
  expect(response.headers.get('cache-control')).toContain('no-store')
  return { status: response.status, body: (await response.json()) as { data: unknown } }
}
// The fixture's transaction freezes Postgres now(), so a lapse is simulated by
// expiring the claim row and moving the application clock past it.
const realNow = Date.now
function advance(seconds: number) {
  const base = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(base + seconds * 1000)
}
async function lapseClaims() {
  await testDb.execute(
    sql`UPDATE kv_store SET expires_at = now() - interval '1 second' WHERE key LIKE 'billing-review:claim:%'`
  )
}
async function review() {
  const { status, body } = await call(Preview, order)
  expect(status).toBe(200)
  expect(body.data).toMatchObject({
    workspaceId,
    status: 'reviewed',
    terms: { planCents: 3600, selection },
  })
  const { reviewId, revision } = body.data as BillingConfirmation
  return { workspaceId, reviewId, revision }
}

function setBillingChanges(value: string | undefined) {
  vi.stubEnv('QUACKBACK_API_BILLING_CHANGES', value)
  resetConfig()
}

beforeEach(async () => {
  vi.stubEnv('BASE_URL', 'https://example.org')
  vi.stubEnv('SECRET_KEY', 'x'.repeat(48))
  setBillingChanges('true')
  await fixture.begin()
  const userId = createId('user') as UserId
  await testDb.insert(user).values({ id: userId, name: 'Tester', email: userId + '@example.org' })
  await testDb
    .insert(principal)
    .values({ id: creator, userId, role: 'admin', type: 'user', createdAt: new Date() })
  remote.catalogue.mockResolvedValue(catalogue())
  cloud.mockResolvedValue({ enabled: true, plan: 'free' })
  remote.checkout.mockResolvedValue({ url: privateLink })
  remote.invoices.mockResolvedValue([
    { id: 'invoice-1', url: privateLink, pdfUrl: privateLink, amountCents: 3600 },
  ])
  owner = await createApiKey({ name: 'Billing', scopes: ['write:billing'] }, creator)
})
afterEach(async () => {
  vi.unstubAllEnvs()
  resetConfig()
  vi.restoreAllMocks()
  Date.now = realNow
  vi.resetAllMocks()
  await fixture.rollback()
})
afterAll(() => fixture.close())

describe('reviewed billing operations', () => {
  it.each(['true', 'false', undefined])(
    'limits billing status with the switch set to %s',
    async (value) => {
      setBillingChanges(value)
      expect((await call(Billing)).body.data).toMatchObject({
        plan: 'free',
        canUpgrade: value === 'true',
        canManageBilling: value === 'true',
      })
    }
  )

  it.each(['true', 'false', undefined])(
    'reports missing billing before checking the switch set to %s',
    async (value) => {
      const input = await review()
      setBillingChanges(value)
      cloud.mockResolvedValue({ enabled: true, plan: null })
      vi.clearAllMocks()
      const disabled = { status: 409, body: { error: { code: 'BILLING_DISABLED' } } }
      expect.soft(await call(Preview, order)).toMatchObject(disabled)
      expect.soft(await call(Change, input)).toMatchObject(disabled)
      const rows = await testDb.execute(
        sql`SELECT key FROM kv_store WHERE key LIKE 'billing-review:%'`
      )
      expect(rows).toEqual([{ key: 'billing-review:plan:' + input.reviewId }])
      for (const method of Object.values(remote)) expect(method).not.toHaveBeenCalled()
    }
  )

  it('refuses reviews by default before checking the workspace ID or storing a review', async () => {
    setBillingChanges(undefined)
    expect(await call(Preview, order)).toMatchObject(changesOff)
    expect(await call(Preview, { ...order, workspaceId: createId('workspace') })).toMatchObject(
      changesOff
    )
    const rows = await testDb.execute(
      sql`SELECT key FROM kv_store WHERE key LIKE 'billing-review:%'`
    )
    expect(rows).toHaveLength(0)
    for (const method of Object.values(remote)) expect(method).not.toHaveBeenCalled()
    expect((await call(Plans)).status).toBe(200)
  })

  it('checks access first and leaves an unconfirmed review unclaimed when changes are off', async () => {
    const input = await review()
    const read = await createApiKey({ name: 'Read', scopes: ['read:billing'] }, creator)
    setBillingChanges('false')
    vi.clearAllMocks()
    const forbidden = { status: 403, body: { error: { code: 'FORBIDDEN' } } }
    expect(await call(Preview, order, read.plainTextKey)).toMatchObject(forbidden)
    expect(await call(Change, input, read.plainTextKey)).toMatchObject(forbidden)
    expect(await call(Change, input)).toMatchObject(changesOff)
    expect(await kvGet('billing-review:claim:initial')).toBeNull()
    expect(await kvGet('billing-review:result:' + input.reviewId)).toBeNull()
    const status = await call(Status, undefined, owner.plainTextKey, input.reviewId)
    expect(status.body.data).toMatchObject({ status: 'reviewed' })
    for (const method of Object.values(remote)) expect(method).not.toHaveBeenCalled()
  })

  it('still returns stored receipts after changes are switched off', async () => {
    const input = await review()
    expect((await call(Change, input)).status).toBe(200)
    setBillingChanges('0')
    vi.clearAllMocks()
    expect(await call(Preview, order)).toMatchObject(changesOff)
    cloud.mockResolvedValue({ enabled: false })
    const replay = await call(Change, input)
    expect(replay.body.data).toEqual({
      workspaceId,
      reviewId: input.reviewId,
      status: 'checkout_required',
      replayed: true,
    })
    const status = await call(Status, undefined, owner.plainTextKey, input.reviewId)
    expect(status.body.data).toMatchObject({ status: 'checkout_required' })
    for (const method of Object.values(remote)) expect(method).not.toHaveBeenCalled()
  })

  it('requires explicit personal scopes, including for reads, and redacts invoice URLs', async () => {
    const legacy = await createApiKey({ name: 'Standard' }, creator)
    const read = await createApiKey({ name: 'Read', scopes: ['read:billing'] }, creator)
    expect((await call(Plans, undefined, '')).status).toBe(401)
    expect((await call(Plans, undefined, legacy.plainTextKey)).status).toBe(403)
    expect((await call(Preview, order, legacy.plainTextKey)).status).toBe(403)
    expect((await call(Preview, order, read.plainTextKey)).status).toBe(403)
    expect(remote.catalogue).not.toHaveBeenCalled()
    const result = await call(Invoices, undefined, read.plainTextKey)
    expect(result.status).toBe(200)
    expect(result.body.data).toEqual([{ id: 'invoice-1', amountCents: 3600 }])
    expect((await call(Plans)).status).toBe(200)
  })

  it('checks workspace and strict JSON before contacting the control plane', async () => {
    expect((await call(Preview, { ...order, workspaceId: createId('workspace') })).status).toBe(412)
    for (const input of [
      { ...order, token: privateLink },
      { ...order, selection: { ...selection, planId: 'invalid' } },
      'x'.repeat(4097),
    ]) {
      const result = await call(Preview, input)
      expect(result.status).toBe(400)
      expect(JSON.stringify(result.body)).not.toContain(privateLink)
    }
    expect(remote.catalogue).not.toHaveBeenCalled()
    cloud.mockResolvedValueOnce({ enabled: false })
    expect((await call(Preview, order)).status).toBe(409)
    expect(remote.catalogue).not.toHaveBeenCalled()
  })

  it('binds the review to a workspace, key, digest and ten-minute lifetime', async () => {
    const other = await createApiKey({ name: 'Other', scopes: ['write:billing'] }, creator)
    const input = await review()
    expect((await call(Change, input, other.plainTextKey)).status).toBe(404)
    expect((await call(Status, undefined, other.plainTextKey, input.reviewId)).status).toBe(404)
    expect((await call(Change, { ...input, workspaceId: createId('workspace') })).status).toBe(412)
    expect((await call(Change, { ...input, revision: 'a'.repeat(64) })).status).toBe(412)
    const key = 'billing-review:plan:' + input.reviewId
    const stored = await kvGet<{ expiresAt: string }>(key)
    expect(Date.parse(stored!.expiresAt) - Date.now()).toBeCloseTo(600000, -4)
    await kvSet(key, { ...stored, expiresAt: new Date(0).toISOString() }, 300)
    expect((await call(Change, input)).status).toBe(412)
    expect(remote.checkout).not.toHaveBeenCalled()
  })

  it('refuses an old review ID confirmed with a newer review revision', async () => {
    const old = await review()
    remote.catalogue.mockResolvedValue(catalogue(3700))
    const newer = await call(Preview, order)
    expect(newer.body.data).toMatchObject({ terms: { planCents: 3700 } })
    const { revision } = newer.body.data as BillingConfirmation
    expect(revision).not.toBe(old.revision)
    // The live terms now hash to `revision`, so only the stored revision of
    // the old review stands between this request and a charge at 3700.
    expect((await call(Change, { ...old, revision })).status).toBe(412)
    expect(remote.checkout).not.toHaveBeenCalled()
  })

  it('refuses changed prices at confirmation', async () => {
    const input = await review()
    remote.catalogue.mockResolvedValueOnce(catalogue(3700))
    expect((await call(Change, input)).status).toBe(412)
    expect(remote.checkout).not.toHaveBeenCalled()
  })

  it.each(['revoked', 'blocked', 'demoted'])(
    'rechecks a key %s during the price refresh',
    async (change) => {
      const input = await review()
      remote.catalogue.mockImplementationOnce(async () => {
        if (change === 'revoked')
          await testDb
            .update(apiKeys)
            .set({ revokedAt: new Date() })
            .where(eq(apiKeys.id, owner.apiKey.id))
        else
          await testDb
            .update(principal)
            .set(change === 'blocked' ? { blockedAt: new Date() } : { role: 'member' })
            .where(eq(principal.id, creator))
        return catalogue()
      })
      expect((await call(Change, input)).status).toBe(change === 'demoted' ? 403 : 401)
      expect(remote.checkout).not.toHaveBeenCalled()
    }
  )

  it('dispatches once and never stores or replays a hosted link', async () => {
    const input = await review()
    const sameGeneration = await review()
    expect(remote.checkout).not.toHaveBeenCalled()
    const receipt = await call(Change, input)
    expect(receipt.body.data).toMatchObject({
      replayed: false,
      status: 'checkout_required',
      url: privateLink,
    })
    expect(remote.checkout).toHaveBeenCalledWith({ ...selection, action: 'checkout' })
    const replay = await call(Change, input)
    expect(replay.body.data).toMatchObject({ replayed: true, status: 'checkout_required' })
    const status = await call(Status, undefined, owner.plainTextKey, input.reviewId)
    expect(status.body.data).toMatchObject({ status: 'checkout_required' })
    expect(JSON.stringify([replay, status])).not.toContain(privateLink)
    expect(await kvGet('billing-review:result:' + input.reviewId)).toBe('checkout_required')
    expect((await call(Change, sameGeneration)).status).toBe(412)
    expect(remote.checkout).toHaveBeenCalledTimes(1)
  })

  it('exposes pending during dispatch and rejects another simultaneous change', async () => {
    const first = await review()
    const second = await review()
    let inFlight, competing
    remote.checkout.mockImplementationOnce(async () => {
      inFlight = await call(Change, first)
      competing = await call(Change, second)
      return { status: 'updated' }
    })
    expect((await call(Change, first)).body.data).toMatchObject({ status: 'updated' })
    expect(inFlight).toMatchObject({ body: { data: { status: 'pending', replayed: true } } })
    expect(competing).toMatchObject({ status: 409 })
    expect(remote.checkout).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['declined', 402, 409],
    ['unknown', 408, 503],
    ['unknown', 502, 503],
  ] as const)(
    'keeps a %s outcome after a provider %i without replaying the action',
    async (outcome, code, http) => {
      const input = await review()
      remote.checkout.mockRejectedValueOnce(new ControlPlaneUnavailableError(privateLink, code))
      const response = await call(Change, input)
      expect(response.status).toBe(http)
      expect(JSON.stringify(response)).not.toContain(privateLink)
      expect((await call(Change, input)).body.data).toMatchObject({
        status: outcome,
        replayed: true,
      })
      if (outcome === 'unknown') {
        const refused = await call(Preview, order)
        expect(refused).toMatchObject({ status: 409, body: { error: { code: 'BILLING_PENDING' } } })
      } else expect((await call(Preview, order)).status).toBe(200)
      expect(remote.checkout).toHaveBeenCalledTimes(1)
    }
  )

  it.each([
    ['workspace_changed', 'BILLING_STALE', 412],
    ['downgrade_pending', 'BILLING_DOWNGRADE_PENDING', 409],
    ['cancellation_pending', 'BILLING_USE_RESUME', 409],
    ['billing_out_of_sync', 'BILLING_OUT_OF_SYNC', 409],
    ['legacy_change_pending', 'BILLING_LEGACY_CHANGE_PENDING', 409],
    ['billing_interval_conflict', 'BILLING_INTERVAL_CONFLICT', 409],
    [privateLink, 'BILLING_DECLINED', 409],
  ] as const)('reports only known conflicts as %s', async (reason, code, status) => {
    const input = await review()
    remote.checkout.mockRejectedValueOnce(new ControlPlaneUnavailableError(reason, 409))
    const response = await call(Change, input)
    expect(response).toMatchObject({ status, body: { error: { code } } })
    expect(JSON.stringify(response)).not.toContain(privateLink)
    expect((await call(Change, input)).body.data).toMatchObject({
      status: 'declined',
      replayed: true,
    })
    expect(remote.checkout).toHaveBeenCalledTimes(1)
  })

  it('issues no review while a claim is held, without contacting the control plane', async () => {
    const first = await review()
    remote.checkout.mockImplementationOnce(async () => {
      remote.catalogue.mockClear()
      const refused = await call(Preview, order)
      expect(refused).toMatchObject({ status: 409, body: { error: { code: 'BILLING_PENDING' } } })
      expect(remote.catalogue).not.toHaveBeenCalled()
      return { status: 'updated' }
    })
    expect((await call(Change, first)).body.data).toMatchObject({ status: 'updated' })
    expect(remote.checkout).toHaveBeenCalledTimes(1)
  })

  it('requires a fresh review once the claim of an unknown outcome lapses', async () => {
    const earlier = await review()
    const input = await review()
    remote.checkout.mockRejectedValueOnce(new ControlPlaneUnavailableError(privateLink, 502))
    expect((await call(Change, input)).status).toBe(503)
    expect((await call(Preview, order)).status).toBe(409)
    expect((await call(Change, earlier)).status).toBe(409)
    expect(remote.checkout).toHaveBeenCalledTimes(1)
    await lapseClaims()
    advance(661)
    expect((await call(Change, earlier)).status).toBe(412)
    expect((await call(Change, input)).body.data).toMatchObject({
      status: 'unknown',
      replayed: true,
    })
    const fresh = await review()
    remote.checkout.mockResolvedValueOnce({ status: 'updated' })
    expect((await call(Change, fresh)).body.data).toMatchObject({
      status: 'updated',
      replayed: false,
    })
    expect((await call(Change, earlier)).status).toBe(412)
    expect(remote.checkout).toHaveBeenCalledTimes(2)
  })

  it('never lets a review prepared during a claim outlive that claim', async () => {
    const input = await review()
    remote.catalogue.mockImplementationOnce(async () => {
      // A slow catalogue read: the claim and its unknown outcome land while
      // this review is still being prepared, long after it started.
      remote.checkout.mockRejectedValueOnce(new ControlPlaneUnavailableError(privateLink, 502))
      expect((await call(Change, input)).status).toBe(503)
      advance(100)
      return catalogue()
    })
    const prepared = await call(Preview, order)
    expect(prepared.status).toBe(200)
    const { reviewId, revision } = prepared.body.data as BillingConfirmation
    const slow = { workspaceId, reviewId, revision }
    expect((await call(Change, slow)).status).toBe(409)
    await lapseClaims()
    advance(561)
    expect((await call(Change, slow)).status).toBe(412)
    expect(remote.checkout).toHaveBeenCalledTimes(1)
  })
})
