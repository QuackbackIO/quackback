import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { personalContext } from './personal-context'
import * as account from '../account'
import { preferencePatch, profilePatch } from '../account-contract'

const calls = vi.hoisted(() => ({
  getNotificationPreferences: vi.fn(),
  updateNotificationPreferences: vi.fn(),
  getUnreadCount: vi.fn(),
  listVisible: vi.fn(),
  changeVisible: vi.fn(),
}))
vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => calls)
vi.mock('@/lib/server/domains/notifications/notification.service', () => calls)
vi.mock('@/lib/server/domains/notifications/visible-inbox', () => calls)
beforeEach(() => vi.resetAllMocks())
describe('the personal account attached to a key', () => {
  it('uses the person for preference reads and writes', async () => {
    const auth = personalContext(['write:account'])
    const edit = { emailMuted: true }
    expect(auth.scopePrincipalId).not.toBe(auth.principalId)
    await account.preferences(auth)
    await account.setPreferences(auth, edit)
    expect(calls.getNotificationPreferences).toHaveBeenCalledWith(auth.scopePrincipalId)
    expect(calls.updateNotificationPreferences).toHaveBeenCalledWith(auth.scopePrincipalId, edit)
  })
  it('requires an identified person', () => {
    const auth = personalContext(['read:account'])
    expect(() => account.preferences({ ...auth, scopePrincipalId: undefined })).toThrow(
      /personal API key/
    )
    expect(() =>
      account.preferences({ ...auth, apiKey: { ...auth.apiKey, kind: 'workspace' } })
    ).toThrow(/personal API key/)
    expect(calls.getNotificationPreferences).not.toHaveBeenCalled()
  })
  it.each([
    ['read:feedback', true, false, false],
    ['write:chat', false, true, false],
    ['read:settings', false, false, true],
    ['write:account', false, false, false],
  ] as const)(
    'keeps counts, pages and individual and batch changes on the same sources for %s',
    async (scope, feedback, chat, settings) => {
      const auth = personalContext(['write:account', scope])
      const principalId = auth.scopePrincipalId
      const actor = expect.objectContaining({
        principalId,
        scopePrincipalId: principalId,
        apiKeyScopes: auth.apiKey.scopes,
      })
      const sources = { feedback, chat, settings }
      const viewer = { principalId, actor, sources }
      const notificationId = createId('notification')
      const url = new URL(
        'https://workspace.example.test/api/v1/notifications?limit=5&unreadOnly=true&cursor=' +
          notificationId
      )
      calls.getUnreadCount.mockResolvedValue(2)
      expect(await account.unread(auth)).toEqual({ count: 2 })
      expect(calls.getUnreadCount).toHaveBeenCalledWith(principalId, actor, sources)
      await account.notifications(auth, url)
      expect(calls.listVisible).toHaveBeenCalledWith(viewer, {
        limit: 5,
        unreadOnly: true,
        cursor: notificationId,
      })
      await account.markRead(auth, notificationId)
      await account.markAllRead(auth)
      await account.archive(auth, notificationId)
      await account.archiveRead(auth)
      expect(calls.changeVisible.mock.calls).toEqual([
        [viewer, 'read', notificationId],
        [viewer, 'read'],
        [viewer, 'archive', notificationId],
        [viewer, 'archive'],
      ])
    }
  )
  it('limits preference changes to the documented channels and profile edits to the current user', () => {
    expect(
      preferencePatch.safeParse({
        matrix: {
          'comment.added': { email: true, push: false },
          ['workflow.' + createId('workflow')]: { inApp: false, email: false },
        },
      }).success
    ).toBe(true)
    expect(
      preferencePatch.safeParse({ matrix: { 'comment.added': { other: true } } }).success
    ).toBe(false)
    expect(profilePatch.parse({ name: ' Maya ', language: null })).toEqual({
      name: 'Maya',
      language: null,
    })
    expect(profilePatch.safeParse({ name: 'Reader', email: 'other@example.test' }).success).toBe(
      false
    )
    expect(profilePatch.safeParse({}).success).toBe(false)
  })
})
