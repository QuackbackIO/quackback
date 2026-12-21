import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { personalContext } from './personal-context'
import { choice, singleSubscriber, importSubscribers } from '../subscribers-contract'
import * as subs from '../subscribers'

const calls = vi.hoisted(() => ({
  listPendingSubscriptionRequests: vi.fn(),
  listOpenIncidentFollows: vi.fn(),
  listStatusSubscriptions: vi.fn(),
  getChangelogSubscriptionStatus: vi.fn(),
  subscribeSelfServe: vi.fn(),
  subscribeAdmin: vi.fn(),
  unsubscribeChangelog: vi.fn(),
  removeStatusSubscriberByAdmin: vi.fn(),
  recordAuditEvent: vi.fn(),
}))
vi.mock('@/lib/server/domains/status', () => calls)
vi.mock('@/lib/server/domains/changelog/changelog-subscription.service', () => calls)
vi.mock('@/lib/server/audit/log', () => calls)
const url = (query: string) =>
  new URL('https://workspace.example.test/api/v1/status/subscribers?' + query)
beforeEach(() => vi.resetAllMocks())

describe('subscriber actions', () => {
  it('requires explicit consent for adding people, including a file import, but permits unsubscribing', () => {
    const email = 'person@example.test'
    expect(singleSubscriber.safeParse({ email }).success).toBe(false)
    expect(choice.safeParse({ subscribed: true }).success).toBe(false)
    expect(choice.safeParse({ subscribed: false }).success).toBe(true)
    expect(importSubscribers.safeParse({ emails: [email], consent: false }).success).toBe(false)
    expect(importSubscribers.safeParse({ emails: [], consent: true }).success).toBe(false)
    expect(
      importSubscribers.safeParse({ emails: Array(5001).fill(email), consent: true }).success
    ).toBe(false)
    expect(importSubscribers.parse({ emails: [' ' + email + ' '], consent: true })).toEqual({
      emails: [email],
      consent: true,
    })
  })
  it('uses the key owner and self-serve consent for a personal change', async () => {
    const auth = personalContext(['write:account'])
    const id = auth.scopePrincipalId
    await subs.chooseChangelog(auth, { subscribed: true })
    expect(calls.subscribeSelfServe).toHaveBeenCalledWith(id)
    expect(calls.subscribeAdmin).not.toHaveBeenCalled()
    await subs.chooseChangelog(auth, { subscribed: false })
    expect(calls.unsubscribeChangelog).toHaveBeenCalledWith(id)
    expect(calls.getChangelogSubscriptionStatus.mock.calls).toEqual([[id], [id]])
    expect(() => subs.myChangelog({ ...auth, scopePrincipalId: undefined })).toThrow(
      /personal API key/
    )
  })
  it('requires a personal key even when a workspace key has an associated person', async () => {
    const owner = personalContext(['write:account'])
    const workspace = { ...owner, apiKey: { ...owner.apiKey, kind: 'workspace' as const } }
    expect(() => subs.myChangelog(workspace)).toThrow(/personal API key/)
    await expect(subs.chooseChangelog(workspace, { subscribed: true })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(calls.getChangelogSubscriptionStatus).not.toHaveBeenCalled()
    expect(calls.subscribeSelfServe).not.toHaveBeenCalled()
  })
  it('records a removal once when the same update is repeated', async () => {
    const auth = personalContext(['write:feedback'])
    const id = createId('principal')
    const headers = new Headers()
    calls.removeStatusSubscriberByAdmin
      .mockResolvedValueOnce({ removed: true })
      .mockResolvedValueOnce({ removed: false })
    expect(await subs.removeStatus(auth, id, headers)).toEqual({ removed: true })
    expect(await subs.removeStatus(auth, id, headers)).toEqual({ removed: false })
    expect(calls.recordAuditEvent).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        event: 'status.subscriber.removed',
        target: { type: 'principal', id },
      })
    )
  })
})

describe('subscription cursors', () => {
  it.each([
    ['status_inc_sub', subs.incidentFollows, calls.listOpenIncidentFollows],
    ['status_sub_req', subs.pendingSubscriptions, calls.listPendingSubscriptionRequests],
  ] as const)(
    'returns the final visible %s ID and skips the look-ahead row',
    async (kind, page, read) => {
      const first = { id: createId(kind) }
      const last = { id: createId(kind) }
      read.mockResolvedValueOnce([first, last]).mockResolvedValueOnce([last])
      const result = await page(url('limit=1'))
      expect(result).toEqual({ data: [first], pagination: { cursor: first.id, hasMore: true } })
      expect(await page(url('limit=1&cursor=' + result.pagination.cursor))).toEqual({
        data: [last],
        pagination: { cursor: null, hasMore: false },
      })
      expect(read).toHaveBeenLastCalledWith(2, first.id)
    }
  )
  it.each([subs.incidentFollows, subs.pendingSubscriptions, subs.statusSubscribers])(
    'validates cursors before loading a page',
    async (page) => {
      await expect(page(url('cursor=' + createId('principal')))).rejects.toThrow()
      expect(calls.listPendingSubscriptionRequests).not.toHaveBeenCalled()
      expect(calls.listOpenIncidentFollows).not.toHaveBeenCalled()
      expect(calls.listStatusSubscriptions).not.toHaveBeenCalled()
    }
  )
})
