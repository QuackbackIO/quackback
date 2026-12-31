import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'

const mockWithApiKeyAuth = vi.fn()
const mockChangeStatuses = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/api/auth')>()),
  withApiKeyAuth: (...args: unknown[]) => mockWithApiKeyAuth(...args),
}))
vi.mock('@/lib/server/domains/posts/post.status-bulk', () => ({
  changeStatuses: (...args: unknown[]) => mockChangeStatuses(...args),
}))
const keyPrincipalRow = vi.hoisted(() => ({
  id: 'principal_01kqhxq697fvgat0fn8rr1r7ew',
  displayName: 'Support',
  role: 'admin',
  type: 'service',
  user: null,
}))
vi.mock('@/lib/server/db', async (original) => ({
  ...(await original<typeof import('@/lib/server/db')>()),
  db: { query: { principal: { findFirst: async () => keyPrincipalRow } } },
}))
vi.mock('@/lib/server/domains/segments/segment-membership.service', () => ({
  segmentIdsForPrincipal: async () => new Set(),
}))

import { Route } from '../bulk-status'

type RouteOpts = { server: { handlers: { POST: (...args: unknown[]) => Promise<Response> } } }
const POST = (Route as unknown as { options: RouteOpts }).options.server.handlers.POST

const P1 = 'post_01kqhxq697fvgat0h1abc12345'
const P2 = 'post_01kqhxq697fvgat0h1abc12346'
const STATUS_ID = 'post_status_01kqhxq697fvgat0h1abc12345'
const KEY_PRINCIPAL = 'principal_01kqhxq697fvgat0fn8rr1r7ew'

function keyAuth() {
  return {
    principalId: KEY_PRINCIPAL,
    role: 'admin',
    importMode: false,
    permissions: new Set([PERMISSIONS.POST_SET_STATUS]),
    apiKey: { name: 'Key', scopes: null },
  }
}

function post(body: unknown) {
  return POST({
    request: new Request('http://test/api/v1/posts/bulk-status', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  })
}

describe('POST /api/v1/posts/bulk-status', () => {
  beforeEach(() => {
    mockWithApiKeyAuth.mockReset()
    mockWithApiKeyAuth.mockResolvedValue(keyAuth())
    mockChangeStatuses.mockReset()
  })

  it('needs post.set_status', async () => {
    mockChangeStatuses.mockResolvedValue({ succeeded: [P1], failed: [] })
    await post({ postIds: [P1], statusId: STATUS_ID })
    expect(mockWithApiKeyAuth).toHaveBeenCalledWith(expect.any(Request), {
      permission: PERMISSIONS.POST_SET_STATUS,
    })
  })

  it('changes the posts in one call and reports each refused post with its reason', async () => {
    mockChangeStatuses.mockResolvedValue({
      succeeded: [P1],
      failed: [{ id: P2, code: 'POST_NOT_FOUND', reason: `Post ${P2} not found` }],
    })
    const res = await post({
      postIds: [P1, P2],
      statusId: STATUS_ID,
      comment: 'Shipped',
      notifySubscribers: false,
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      data: {
        succeeded: [P1],
        failed: [{ id: P2, code: 'POST_NOT_FOUND', message: `Post ${P2} not found` }],
      },
    })
    expect(mockChangeStatuses).toHaveBeenCalledTimes(1)
    expect(mockChangeStatuses).toHaveBeenCalledWith(
      [P1, P2],
      STATUS_ID,
      expect.objectContaining({ principalId: KEY_PRINCIPAL }),
      expect.objectContaining({
        notifySubscribers: false,
        policyActor: expect.objectContaining({ principalId: KEY_PRINCIPAL }),
        comment: expect.objectContaining({
          content: 'Shipped',
          author: expect.objectContaining({ principalId: KEY_PRINCIPAL, role: 'admin' }),
        }),
      })
    )
  })

  it(`refuses more than 200 posts, or none, before changing anything`, async () => {
    const many = Array.from({ length: 201 }, () => P1)
    expect((await post({ postIds: many, statusId: STATUS_ID })).status).toBe(400)
    expect((await post({ postIds: [], statusId: STATUS_ID })).status).toBe(400)
    expect(mockChangeStatuses).not.toHaveBeenCalled()
  })

  it('refuses ids that are not post ids', async () => {
    const res = await post({ postIds: ['board_01kqhxq697fvgat0h1abc12345'], statusId: STATUS_ID })
    expect(res.status).toBe(400)
    expect(mockChangeStatuses).not.toHaveBeenCalled()
  })

  it('answers 404 when the status does not exist', async () => {
    const { NotFoundError } = await import('@/lib/shared/errors')
    mockChangeStatuses.mockRejectedValue(new NotFoundError('STATUS_NOT_FOUND', 'Status not found'))
    const res = await post({ postIds: [P1], statusId: STATUS_ID })
    expect(res.status).toBe(404)
  })
})
