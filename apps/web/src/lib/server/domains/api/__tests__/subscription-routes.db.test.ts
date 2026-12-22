import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { testDb, createDbTestFixture } from '@/lib/server/__tests__/db-test-fixture'
import { principal, user } from '@/lib/server/db'
import { requestAs } from './route-fixture'
import { Route as subscribers } from '@/routes/api/v1/status/subscribers/index'
import { Route as follows } from '@/routes/api/v1/status/subscribers/follows'
import { Route as counts } from '@/routes/api/v1/status/subscribers/counts'
import { Route as pending } from '@/routes/api/v1/status/subscribers/pending'
import { Route as profile } from '@/routes/api/v1/profile/changelog'
import { Route as other } from '@/routes/api/v1/users/$principalId.changelog'
import { personalContext } from './personal-context'

const service = vi.hoisted(() => ({
  listStatusSubscriptions: vi.fn(),
  listOpenIncidentFollows: vi.fn(),
  getStatusSubscriptionCounts: vi.fn(),
  countPendingSubscriptionRequests: vi.fn(),
  listPendingSubscriptionRequests: vi.fn(),
  getChangelogSubscriptionStatus: vi.fn(),
  subscribeSelfServe: vi.fn(),
  subscribeAdmin: vi.fn(),
  unsubscribeChangelog: vi.fn(),
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))
vi.mock('@/lib/server/domains/status', () => service)
vi.mock('@/lib/server/domains/changelog/changelog-subscription.service', () => service)

function call(
  route: unknown,
  scopes: ApiKeyScope[],
  permissions: PermissionKey[],
  body?: unknown,
  principalId = createId('principal')
) {
  return requestAs(route, personalContext(scopes, ...permissions), {
    path: 'subscriptions',
    method: body === undefined ? 'GET' : 'PATCH',
    params: { principalId },
    body,
  })
}
beforeEach(() => {
  vi.resetAllMocks()
  service.listStatusSubscriptions.mockResolvedValue({ items: [], nextCursor: null, hasMore: false })
  service.listOpenIncidentFollows.mockResolvedValue([])
  service.getStatusSubscriptionCounts.mockResolvedValue({})
  service.countPendingSubscriptionRequests.mockResolvedValue(0)
  service.listPendingSubscriptionRequests.mockResolvedValue([])
  service.getChangelogSubscriptionStatus.mockResolvedValue({ subscribed: true })
})
describe('reading status subscribers', () => {
  for (const [route, name] of [
    [subscribers, 'listStatusSubscriptions'],
    [counts, 'getStatusSubscriptionCounts'],
    [pending, 'listPendingSubscriptionRequests'],
    [follows, 'listOpenIncidentFollows'],
  ] as const) {
    it(name + ' needs both the subscription manager and the key scope', async () => {
      expect((await call(route, ['read:feedback'], [P.POST_VIEW_PRIVATE])).status).toBe(403)
      expect((await call(route, [], [P.STATUS_PAGE_MANAGE])).status).toBe(403)
      expect(service[name]).not.toHaveBeenCalled()
      expect((await call(route, ['read:feedback'], [P.STATUS_PAGE_MANAGE])).status).toBe(200)
      expect(service[name]).toHaveBeenCalledOnce()
    })
  }
})
it('separates reading a personal changelog preference from changing it', async () => {
  const body = { subscribed: true }
  expect((await call(profile, ['read:feedback'], [])).status).toBe(403)
  expect(service.getChangelogSubscriptionStatus).not.toHaveBeenCalled()
  expect((await call(profile, ['read:account'], [])).status).toBe(200)
  expect((await call(profile, ['read:account'], [], body)).status).toBe(403)
  expect(service.subscribeSelfServe).not.toHaveBeenCalled()
  expect((await call(profile, ['write:account'], [], body)).status).toBe(200)
  expect(service.subscribeSelfServe).toHaveBeenCalledOnce()
  expect(service.subscribeAdmin).not.toHaveBeenCalled()
})
const fixture = await createDbTestFixture()
describe.skipIf(!fixture.available)('changing a person’s changelog preference', () => {
  beforeEach(fixture.begin)
  afterEach(fixture.rollback)
  afterAll(fixture.close)
  it('limits reads and opt-ins to people and requires explicit consent', async () => {
    const id = createId('principal'),
      bot = createId('principal'),
      userId = createId('user')
    await testDb.insert(user).values({ id: userId, name: 'Member', email: 'member@example.test' })
    await testDb.insert(principal).values([
      { id, userId, type: 'user', role: 'member', createdAt: new Date() },
      { id: bot, type: 'service', displayName: 'Automation', createdAt: new Date() },
    ])
    const read = (target: typeof id) =>
      call(other, ['read:feedback'], [P.PEOPLE_VIEW], undefined, target)
    const change = (target: typeof id, consent?: true) =>
      call(
        other,
        ['write:feedback'],
        [P.PEOPLE_MANAGE, P.PEOPLE_VIEW],
        { subscribed: true, consent },
        target
      )
    expect((await read(bot)).status).toBe(404)
    expect((await change(bot, true)).status).toBe(404)
    expect(service.getChangelogSubscriptionStatus).not.toHaveBeenCalled()
    expect((await change(id)).status).toBe(400)
    expect(service.subscribeAdmin).not.toHaveBeenCalled()
    expect((await read(id)).status).toBe(200)
    expect((await change(id, true)).status).toBe(200)
    expect(service.subscribeAdmin).toHaveBeenCalledExactlyOnceWith(id)
  })
})
