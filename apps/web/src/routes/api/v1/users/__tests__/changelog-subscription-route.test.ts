/**
 * GET/PUT /api/v1/users/:principalId/changelog-subscription: auth, input
 * handling and response shape. The service layer is mocked.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateId } from '@quackback/ids'

const mockGet = vi.fn()
const mockSet = vi.fn()
const mockAuth = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', () => ({
  withApiKeyAuth: (...args: unknown[]) => mockAuth(...args),
}))
vi.mock('@/lib/server/domains/changelog/changelog-subscription.service', () => ({
  getPortalUserChangelogSubscription: (...args: unknown[]) => mockGet(...args),
  setPortalUserChangelogSubscription: (...args: unknown[]) => mockSet(...args),
}))

import { Route } from '../$principalId.changelog-subscription'
import { PERMISSIONS } from '@/lib/shared/permissions'

type Handler = (args: { request: Request; params: Record<string, string> }) => Promise<Response>
const handlers = (Route as unknown as { options: { server: { handlers: Record<string, Handler> } } })
  .options.server.handlers

const principalId = generateId('principal')
const url = `http://test/api/v1/users/${principalId}/changelog-subscription`

const get = (id: string = principalId) =>
  handlers.GET({ request: new Request(url), params: { principalId: id } })
const put = (body: unknown, id: string = principalId) =>
  handlers.PUT({
    request: new Request(url, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: { principalId: id },
  })

beforeEach(() => {
  vi.clearAllMocks()
  mockAuth.mockResolvedValue({ role: 'admin' })
})

describe('GET changelog-subscription', () => {
  it('needs people.view and returns the status', async () => {
    const unsubscribedAt = new Date('2026-01-02T03:04:05.000Z')
    mockGet.mockResolvedValue({ principalId, subscribed: false, source: 'auto', unsubscribedAt })

    const res = await get()

    expect(mockAuth).toHaveBeenCalledWith(expect.any(Request), {
      permission: PERMISSIONS.PEOPLE_VIEW,
    })
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({
      principalId,
      subscribed: false,
      source: 'auto',
      unsubscribedAt: '2026-01-02T03:04:05.000Z',
    })
  })

  it('answers 404 for a principal that is not a portal user', async () => {
    mockGet.mockResolvedValue(null)
    expect((await get()).status).toBe(404)
  })

  it('refuses a malformed principal ID before querying', async () => {
    const res = await get('not-an-id')
    expect(res.status).toBe(400)
    expect(mockGet).not.toHaveBeenCalled()
  })
})

describe('PUT changelog-subscription', () => {
  it('needs people.manage and relays a self-serve opt-in', async () => {
    mockSet.mockResolvedValue({
      principalId,
      subscribed: true,
      source: 'self_serve',
      unsubscribedAt: null,
    })

    const res = await put({ subscribed: true, source: 'self_serve' })

    expect(mockAuth).toHaveBeenCalledWith(expect.any(Request), {
      permission: PERMISSIONS.PEOPLE_MANAGE,
    })
    expect(mockSet).toHaveBeenCalledWith(principalId, true, 'self_serve')
    expect(res.status).toBe(200)
    expect((await res.json()).data).toEqual({
      principalId,
      subscribed: true,
      source: 'self_serve',
      unsubscribedAt: null,
    })
  })

  it('defaults the source to admin', async () => {
    mockSet.mockResolvedValue({ principalId, subscribed: false, source: null, unsubscribedAt: null })
    await put({ subscribed: false })
    expect(mockSet).toHaveBeenCalledWith(principalId, false, 'admin')
  })

  it('rejects a body without subscribed, or with another source', async () => {
    expect((await put({})).status).toBe(400)
    expect((await put({ subscribed: true, source: 'auto' })).status).toBe(400)
    expect(mockSet).not.toHaveBeenCalled()
  })

  it('answers 404 for a principal that is not a portal user', async () => {
    mockSet.mockResolvedValue(null)
    expect((await put({ subscribed: true })).status).toBe(404)
  })
})
