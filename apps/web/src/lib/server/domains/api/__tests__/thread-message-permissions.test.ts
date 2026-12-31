import { beforeEach, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as availability } from '@/routes/api/v1/inbox/availability'
import { Route as saved } from '@/routes/api/v1/messages/saved'
import { Route as message } from '@/routes/api/v1/messages/$messageId'
import { Route as flag } from '@/routes/api/v1/messages/$messageId.saved'
import { Route as react } from '@/routes/api/v1/messages/$messageId.reaction'
import { Route as unreact } from '@/routes/api/v1/messages/$messageId.reaction.remove'

const action = vi.hoisted(() => vi.fn())
vi.mock('../messages', () => ({
  message: action,
  edit: action,
  remove: action,
  save: action,
  unsave: action,
  react: action,
  unreact: action,
  saved: action,
}))
vi.mock('../thread-controls', () => ({ availability: action, setAvailability: action }))
beforeEach(() => action.mockClear())

const messageId = createId('conversation_message')
const emoji = { emoji: '👍' }
const permissions = [P.CONVERSATION_VIEW, P.CONVERSATION_REPLY, P.CONVERSATION_NOTE] as const
for (const [route, method, path, body] of [
  [availability, 'GET', 'inbox/availability'],
  [availability, 'PATCH', 'inbox/availability', { availability: 'away' }],
  [saved, 'GET', 'messages/saved'],
  [message, 'GET', 'messages/:id'],
  [message, 'PATCH', 'messages/:id', { content: 'Correction' }],
  [message, 'DELETE', 'messages/:id'],
  [flag, 'PUT', 'messages/:id/saved'],
  [flag, 'DELETE', 'messages/:id/saved'],
  [react, 'POST', 'messages/:id/reaction', emoji],
  [unreact, 'POST', 'messages/:id/reaction/remove', emoji],
] as const) {
  it(
    'refuses ' + method + ' ' + path + ' before invoking the service when a grant is missing',
    async () => {
      const denied = [
        personalContext(['write:account', 'write:chat']),
        personalContext(['write:account'], ...permissions),
      ]
      if (route !== message || method !== 'GET')
        denied.push(personalContext(['write:chat'], ...permissions))
      if (route === react || route === unreact)
        denied.push(
          personalContext(['write:account', 'write:chat'], P.CONVERSATION_VIEW, P.CONVERSATION_NOTE)
        )
      const request = { method, path: path.replace(':id', messageId), params: { messageId }, body }
      for (const key of denied) {
        const res = await requestAs(route, key, request)
        expect(res.status).toBe(403)
      }
      expect(action).not.toHaveBeenCalled()
      action.mockResolvedValueOnce({})
      const allowed = personalContext(['write:account', 'write:chat'], ...permissions)
      expect((await requestAs(route, allowed, request)).status).toBe(200)
      expect(action).toHaveBeenCalledTimes(1)
    }
  )
}
