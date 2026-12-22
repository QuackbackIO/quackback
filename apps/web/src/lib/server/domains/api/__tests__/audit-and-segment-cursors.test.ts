import { beforeEach, describe, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { Route as audit } from '@/routes/api/v1/audit'
import { Route as members } from '@/routes/api/v1/segments/$slug.members'

const stub = vi.hoisted(() => ({ queryAuditEvents: vi.fn(), findSegment: vi.fn() }))
vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))
vi.mock('../auth', () => ({
  withApiKeyAuth: vi.fn(async () => ({})),
  assertApiPermissions: vi.fn(),
}))
vi.mock('@/lib/server/domains/settings/cloud/entitlements', () => ({ requireEntitlement: vi.fn() }))
vi.mock('@/lib/server/audit/log', () => ({ queryAuditEvents: stub.queryAuditEvents }))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: { query: { segments: { findFirst: stub.findSegment } } },
}))

type Get = (ctx: { request: Request; params: { slug: string } }) => Promise<Response>
async function get(route: unknown, query: string) {
  const fn = (route as { options: { server: { handlers: { GET: Get } } } }).options.server.handlers
    .GET
  const url =
    'https://app.example.com/api/v1/' +
    (route === audit ? 'audit' : 'segments/demo/members') +
    '?' +
    query
  return fn({ request: new Request(url), params: { slug: 'demo' } })
}

describe('audit and segment paging', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    stub.queryAuditEvents.mockResolvedValue([])
    stub.findSegment.mockResolvedValue({ id: createId('segment') })
  })
  it.each([
    ['audit', audit],
    ['members', members],
  ] as const)('returns a restartable error for bad %s cursors', async (_name, route) => {
    for (const cursor of ['malformed', createId('post')]) {
      const response = await get(route, 'cursor=' + cursor)
      expect(response.status).toBe(400)
      expect((await response.json()).error.code).toBe('INVALID_CURSOR')
    }
    expect(stub.queryAuditEvents).not.toHaveBeenCalled()
  })
  it('preserves the audit anchor and filter, distinguishing invalid filters from an invalid cursor', async () => {
    const id = createId('audit_log')
    const response = await get(audit, 'eventType=api.write&cursor=' + id)
    expect(response.status).toBe(200)
    expect(stub.queryAuditEvents).toHaveBeenCalledWith(
      expect.objectContaining({ beforeId: id, eventType: 'api.write' })
    )
    for (const raw of ['from=not-a-date', 'cursor=' + id + '&cursor=' + id]) {
      const result = await get(audit, raw)
      expect(result.status).toBe(400)
      expect((await result.json()).error.code).toBe('VALIDATION_ERROR')
    }
    expect(stub.queryAuditEvents).toHaveBeenCalledTimes(1)
  })
})
