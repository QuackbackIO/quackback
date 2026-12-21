/** Test the route and API key checks without contacting a tracker. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P, type PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import { personalContext } from './personal-context'
import { Route as ticket } from '@/routes/api/v1/tickets/$ticketId.issues'
import { Route as link } from '@/routes/api/v1/tickets/$ticketId.issues.$issueLinkId'
import { Route as preview } from '@/routes/api/v1/tickets/$ticketId.issue-preview'
import { Route as send } from '@/routes/api/v1/tickets/$ticketId.issue-operations'
import { Route as operation } from '@/routes/api/v1/tickets/$ticketId.issue-operations.$operationId'
import { Route as post } from '@/routes/api/v1/posts/$postId.issues'
import { Route as search } from '@/routes/api/v1/integrations/issue-search'
import { Route as statuses } from '@/routes/api/v1/integrations/issue-statuses'

const lookup = vi.hoisted(() => ({ key: vi.fn(), authority: vi.fn() }))
const tracker = vi.hoisted(() => ({
  listTicketIssues: vi.fn(),
  listPostIssues: vi.fn(),
  removeIssue: vi.fn(),
  linkIssue: vi.fn(),
  previewIssue: vi.fn(),
  sendIssue: vi.fn(),
  issueStatus: vi.fn(),
  search: vi.fn(),
  statuses: vi.fn(),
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
vi.mock('../issues', () => tracker)

type Handler = (event: { request: Request; params: Record<string, string> }) => Promise<Response>
const params = {
  ticketId: createId('ticket'),
  issueLinkId: createId('ticket_external_link'),
  postId: createId('post'),
  operationId: '4dc904af-0d93-4cab-b776-d0eb51c90de5',
}
const assign = [P.TICKET_ASSIGN, P.TICKET_VIEW] as const
const integration = ['read:settings', 'read:feedback', 'read:access'] as const
const issue = { provider: 'github', message: 'omit', revision: 'b'.repeat(64) }
const routes = [
  [ticket, 'GET', 'listTicketIssues', ['read:chat'], [P.TICKET_VIEW]],
  [
    ticket,
    'POST',
    'linkIssue',
    ['write:chat'],
    assign,
    { provider: 'github', reference: 'acme/sample#1' },
  ],
  [link, 'DELETE', 'removeIssue', ['write:chat'], assign],
  [preview, 'GET', 'previewIssue', ['read:chat'], [P.TICKET_VIEW]],
  [send, 'POST', 'sendIssue', ['write:chat', 'write:account'], assign, issue],
  [operation, 'GET', 'issueStatus', ['read:chat'], [P.TICKET_VIEW]],
  [post, 'GET', 'listPostIssues', ['read:feedback'], [P.POST_VIEW_PRIVATE]],
  [search, 'GET', 'search', integration, [P.INTEGRATION_MANAGE]],
  [statuses, 'GET', 'statuses', integration, [P.INTEGRATION_MANAGE]],
] as const
beforeEach(() => vi.resetAllMocks())
for (const [route, method, name, scopes, permissions, body] of routes) {
  const handler = (
    route as unknown as { options: { server: { handlers: Record<string, Handler> } } }
  ).options.server.handlers[method]!
  const service = tracker[name]
  async function call(
    grants: readonly ApiKeyScope[],
    held: readonly PermissionKey[],
    input: unknown = body
  ) {
    const auth = personalContext([...grants], ...held)
    lookup.key.mockResolvedValueOnce(auth.apiKey)
    lookup.authority.mockResolvedValueOnce(auth)
    service.mockResolvedValue({ ok: true })
    const request = new Request('https://workspace.example.org/api/v1/example?provider=github', {
      method,
      headers: { authorization: 'Bearer synthetic', 'content-type': 'application/json' },
      ...(method === 'POST' ? { body: JSON.stringify(input) } : {}),
    })
    return handler({ request, params })
  }
  describe(method + ' ' + name, () => {
    it('accepts the documented grants', async () => {
      expect((await call(scopes, permissions)).status).toBe(200)
      expect(service).toHaveBeenCalledOnce()
    })
    for (const scope of scopes)
      it('requires ' + scope, async () => {
        expect(
          (
            await call(
              scopes.filter((s) => s !== scope),
              permissions
            )
          ).status
        ).toBe(403)
        expect(service).not.toHaveBeenCalled()
      })
    for (const key of permissions)
      it('requires ' + key, async () => {
        expect(
          (
            await call(
              scopes,
              permissions.filter((p) => p !== key)
            )
          ).status
        ).toBe(403)
        expect(service).not.toHaveBeenCalled()
      })
    if (name === 'search' || name === 'statuses')
      it('keeps tracker management separate from viewing a connection', async () => {
        expect((await call(scopes, [P.INTEGRATION_VIEW])).status).toBe(403)
        expect(service).not.toHaveBeenCalled()
      })
    if (method === 'POST')
      it('validates the exact request before dispatch', async () => {
        expect((await call(scopes, permissions, { ...body, extra: true })).status).toBe(400)
        expect(service).not.toHaveBeenCalled()
      })
    if (name === 'sendIssue')
      it.each([
        { provider: issue.provider, revision: issue.revision },
        { provider: issue.provider, message: 'include' },
        { ...issue, revision: 'old' },
      ])('requires a reviewed revision and message choice with %j', async (input) => {
        expect((await call(scopes, permissions, input)).status).toBe(400)
        expect(service).not.toHaveBeenCalled()
      })
  })
}
