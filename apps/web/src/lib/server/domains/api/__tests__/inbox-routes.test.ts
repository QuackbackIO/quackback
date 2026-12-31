/** Exercise the real route gates separately from per-action checks in the bulk services. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { ALL_PERMISSIONS, PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { personalContext } from './personal-context'
import { Route as inbox } from '@/routes/api/v1/inbox/index'
import { Route as counts } from '@/routes/api/v1/inbox/counts'
import { Route as tagUsage } from '@/routes/api/v1/conversation-tags/usage'
import { Route as conversations } from '@/routes/api/v1/conversations/bulk'
import { Route as tickets } from '@/routes/api/v1/tickets/bulk'

const lookup = vi.hoisted(() => ({ key: vi.fn(), authority: vi.fn() }))
const service = vi.hoisted(() => ({
  listInbox: vi.fn(),
  inboxCounts: vi.fn(),
  labelUsage: vi.fn(),
  updateManyConversations: vi.fn(),
  updateManyTickets: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('@/lib/server/domains/api-keys/api-key.service', () => ({ verifyApiKey: lookup.key }))
vi.mock('@/lib/server/domains/api-keys/api-key-authority', () => ({
  resolveApiKeyAuthority: lookup.authority,
}))
vi.mock('../rate-limit', () => ({
  getClientIp: () => '127.0.0.1',
  checkRateLimit: async () => ({ allowed: true }),
}))
vi.mock('../inbox', () => service)
vi.mock('../inbox-bulk', () => service)
vi.mock('../support-actions', () => service)

const views = [P.CONVERSATION_VIEW, P.TICKET_VIEW] as const
const action = { type: 'assign', assignTo: null }
const cases = [
  [inbox, 'listInbox', views],
  [counts, 'inboxCounts', views],
  [tagUsage, 'labelUsage', [P.CONVERSATION_MANAGE_TAGS]],
  [
    conversations,
    'updateManyConversations',
    [
      P.CONVERSATION_ASSIGN,
      P.CONVERSATION_SET_STATUS,
      P.CONVERSATION_SET_TAGS,
      P.CONVERSATION_MANAGE,
      P.CONVERSATION_REPLY,
    ],
    { conversationIds: [createId('conversation')], action },
  ],
  [
    tickets,
    'updateManyTickets',
    [P.TICKET_ASSIGN, P.TICKET_SET_STATUS],
    { ticketIds: [createId('ticket')], action },
  ],
] as const

type Handler = (event: { request: Request }) => Promise<Response>
beforeEach(() => vi.resetAllMocks())
for (const [route, name, allowed, body] of cases) {
  const method = body ? 'POST' : 'GET'
  const scope = body ? 'write:chat' : 'read:chat'
  const dispatch = service[name]
  const handler = (
    route as unknown as {
      options: { server: { handlers: Record<string, Handler> } }
    }
  ).options.server.handlers[method]!
  async function call(scopes: ApiKeyScope[], permissions: readonly PermissionKey[]) {
    const auth = personalContext(scopes, ...permissions)
    lookup.key.mockResolvedValueOnce(auth.apiKey)
    lookup.authority.mockResolvedValueOnce(auth)
    dispatch.mockResolvedValue({ data: [], pagination: { cursor: null, hasMore: false } })
    return handler({
      request: new Request('https://workspace.example.org/api/v1/' + name, {
        method,
        headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      }),
    })
  }
  describe(method + ' ' + name, () => {
    for (const permission of allowed) {
      it('dispatches with ' + scope + ' and ' + permission, async () => {
        expect((await call([scope], [permission])).status).toBe(200)
        expect(dispatch).toHaveBeenCalledOnce()
      })
    }
    it('refuses unrelated permissions before dispatch', async () => {
      const unrelated = ALL_PERMISSIONS.filter((p) => !allowed.some((key) => key === p))
      expect((await call([scope], unrelated)).status).toBe(403)
      expect(dispatch).not.toHaveBeenCalled()
    })
    it('requires ' + scope + ' even with all the matching permissions', async () => {
      expect(
        (await call(body ? ['read:chat', 'write:feedback'] : ['read:feedback'], allowed)).status
      ).toBe(403)
      expect(dispatch).not.toHaveBeenCalled()
    })
  })
}
