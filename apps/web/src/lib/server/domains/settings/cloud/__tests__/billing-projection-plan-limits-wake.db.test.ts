/**
 * A billing projection asks the job worker to look at the workspace again
 * when it moves the workspace's next plan limits moment.
 *
 * The control plane's push no longer counts as the workspace being used
 * (`isActivitySignal`), so it no longer wakes a parked workspace by accident.
 * A parked workspace's wake is computed when it parks, so a push that sets a
 * new term expiry, or starts a grace, must have the worker recompute it, or
 * the reminder and enforced emails would never go out. A push that moves
 * nothing the clock acts on wakes nothing.
 */
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { settings } from '@/lib/server/db'
import type { BillingProjection } from '../billing-projection'

vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

const postJobWake = vi.fn()
vi.mock('@/lib/server/jobs/wake', () => ({ postJobWake }))

const { writeBillingProjection } = await import('../billing-projection.write')

const LIMITS = {
  maxBoards: 25,
  maxPosts: 1_000,
  maxTeamSeats: 10,
  maxStatusComponents: 25,
  maxCustomRoles: 5,
  maxSendingDomains: 3,
  aiTokensPerMonth: 100_000,
  emailsPerMonth: null,
  apiRequestsPerMonth: 100_000,
  apiRequestsPerMinute: 600,
  maxInboundEmailAddresses: null,
  maxHelpCenterLocales: null,
  maxStatusSubscribers: null,
  maxStatusMonitors: null,
  minStatusMonitorIntervalSeconds: null,
  maxStatusMonitorLocations: null,
  portalInvitesPerDay: null,
  teamInvitesPerDay: null,
}

const projection = (version: number, planLimitsExpireAt: string | null): BillingProjection => ({
  version,
  effectivePlan: 'pro',
  trialStartedAt: null,
  trialExpiresAt: null,
  subscriptionStatus: null,
  entitlements: {},
  freeLimits: LIMITS,
  planLimits: LIMITS,
  planLimitsExpireAt,
  canUpgrade: true,
  canManageBilling: false,
  renewalAt: null,
  cancellationAt: null,
})

const WORKSPACE_KEY = 'inst_acme'
const fixture = await createDbTestFixture()
let previousInstanceId: string | undefined

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

beforeEach(async () => {
  expect(fixture.available).toBe(true)
  await fixture.begin()
  postJobWake.mockClear()
  previousInstanceId = process.env.QUACKBACK_INSTANCE_ID
  process.env.QUACKBACK_INSTANCE_ID = WORKSPACE_KEY
  await testDb
    .insert(settings)
    .values({ id: createId('workspace'), name: 'Acme', slug: 'acme', createdAt: new Date() })
})
afterEach(async () => {
  if (previousInstanceId === undefined) delete process.env.QUACKBACK_INSTANCE_ID
  else process.env.QUACKBACK_INSTANCE_ID = previousInstanceId
  await fixture.rollback()
})
afterAll(fixture.close)

it('wakes the worker when the push sets a term expiry', async () => {
  await writeBillingProjection(WORKSPACE_KEY, projection(1, inDays(14)))
  expect(postJobWake).toHaveBeenCalledTimes(1)
})

it('wakes it again when the expiry moves', async () => {
  await writeBillingProjection(WORKSPACE_KEY, projection(1, inDays(14)))
  postJobWake.mockClear()
  await writeBillingProjection(WORKSPACE_KEY, projection(2, inDays(21)))
  expect(postJobWake).toHaveBeenCalledTimes(1)
})

it('does not wake it for a push that moves nothing on the clock', async () => {
  const expiry = inDays(14)
  await writeBillingProjection(WORKSPACE_KEY, projection(1, expiry))
  postJobWake.mockClear()
  const moreSeats = projection(2, expiry)
  moreSeats.planLimits = { ...LIMITS, maxTeamSeats: 50 }
  await writeBillingProjection(WORKSPACE_KEY, moreSeats)
  expect(postJobWake).not.toHaveBeenCalled()
})

it('does not wake it for an idempotent replay', async () => {
  const same = projection(1, inDays(14))
  await writeBillingProjection(WORKSPACE_KEY, same)
  postJobWake.mockClear()
  await writeBillingProjection(WORKSPACE_KEY, same)
  expect(postJobWake).not.toHaveBeenCalled()
})
