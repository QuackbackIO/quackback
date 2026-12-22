/**
 * GET /api/v1/users, GET and PATCH /api/v1/users/:principalId: input handling
 * and error copy. The service layer is mocked; these pin what the routes hand
 * it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { generateId } from '@quackback/ids'
import { decodeCursor, encodeCursor } from '@/lib/server/domains/api/responses'

const mockListPortalUsers = vi.fn()
const mockGetPortalUserDetail = vi.fn()
const mockUpdatePortalUser = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', async (original) => ({
  apiKeyHolds: (await original<typeof import('@/lib/server/domains/api/auth')>()).apiKeyHolds,
  withApiKeyAuth: vi.fn(async () => ({
    role: 'admin',
    permissions: new Set(['people.view', 'comment.moderate']),
    apiKey: { scopes: ['read:feedback'] },
  })),
}))
vi.mock('@/lib/server/domains/users/user.service', () => ({
  listPortalUsers: (...args: unknown[]) => mockListPortalUsers(...args),
}))
vi.mock('@/lib/server/domains/users/user.detail', () => ({
  getPortalUserDetail: (...args: unknown[]) => mockGetPortalUserDetail(...args),
}))
vi.mock('@/lib/server/domains/users/user.identify', () => ({
  updatePortalUser: (...args: unknown[]) => mockUpdatePortalUser(...args),
}))

import { Route as ListRoute } from '../index'
import { Route as DetailRoute } from '../$principalId'

type Get = (args: { request: Request; params?: Record<string, string> }) => Promise<Response>
const handlers = (route: unknown) =>
  (route as { options: { server: { handlers: { GET: Get; PATCH: Get } } } }).options.server.handlers

const list = (query: string) =>
  handlers(ListRoute).GET({ request: new Request(`http://test/api/v1/users${query}`) })

beforeEach(() => {
  vi.clearAllMocks()
  mockListPortalUsers.mockResolvedValue({ items: [], total: 0, hasMore: false })
})

describe('GET /api/v1/users', () => {
  it('refuses a malformed segmentIds filter with a 400 before querying', async () => {
    const res = await list(`?segmentIds=${generateId('segment')},not-an-id`)

    expect(res.status).toBe(400)
    expect((await res.json()).error).toEqual({
      code: 'VALIDATION_ERROR',
      message: 'Invalid segment IDs format',
    })
    expect(mockListPortalUsers).not.toHaveBeenCalled()
  })

  it('passes valid segment IDs and withholds comment moderation on a read-only key', async () => {
    const segmentId = generateId('segment')
    await list(`?segmentIds=${segmentId}`)
    expect(mockListPortalUsers).toHaveBeenCalledWith(
      expect.objectContaining({ segmentIds: [segmentId] }),
      new Set(['people.view'])
    )
  })

  it('continues from the cursor row offset whatever the new limit', async () => {
    mockListPortalUsers.mockResolvedValue({
      items: [{}, {}, {}].map(() => ({
        principalId: generateId('principal'),
        joinedAt: new Date(),
        metadata: null,
      })),
      total: 6,
      hasMore: true,
    })

    const res = await list(`?limit=3&cursor=${encodeCursor(2)}`)

    expect(mockListPortalUsers).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 2, limit: 3 }),
      new Set(['people.view'])
    )
    const body = await res.json()
    const next = body.meta.pagination.cursor
    expect(decodeCursor(next)).toBe(5)
    expect(next).toBe(encodeCursor(5, body.data[2].principalId))
  })
})

describe('GET /api/v1/users/:principalId', () => {
  it('says "User not found" for an unknown principal', async () => {
    mockGetPortalUserDetail.mockResolvedValue(null)

    const res = await handlers(DetailRoute).GET({
      request: new Request('http://test/api/v1/users/x'),
      params: { principalId: generateId('principal') },
    })

    expect(mockGetPortalUserDetail).toHaveBeenCalledWith(expect.any(String), {
      permissions: new Set(['people.view']),
    })
    expect(res.status).toBe(404)
    expect((await res.json()).error).toEqual({
      code: 'NOT_FOUND',
      message: 'User not found',
    })
  })
})

describe('PATCH /api/v1/users/:principalId language', () => {
  const principalId = generateId('principal')
  const patch = (body: Record<string, unknown>) =>
    handlers(DetailRoute).PATCH({
      request: new Request('http://test/api/v1/users/x', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      params: { principalId },
    })

  beforeEach(() => {
    mockUpdatePortalUser.mockResolvedValue({
      principalId,
      userId: 'user_1',
      name: 'Sam',
      email: 'sam@example.com',
      image: null,
      emailVerified: true,
      externalId: null,
      attributes: {},
      createdAt: new Date('2026-12-01T00:00:00Z'),
      language: { language: 'de', source: 'chosen', chosen: 'de', detected: 'fr' },
    })
  })

  it("sets the person's language for them, and answers with it and its source", async () => {
    const res = await patch({ language: 'de' })
    expect(res.status).toBe(200)
    expect(mockUpdatePortalUser).toHaveBeenCalledWith(principalId, { language: 'de' })
    expect((await res.json()).data.language).toEqual({
      language: 'de',
      source: 'chosen',
      chosen: 'de',
      detected: 'fr',
    })
  })

  it('clears it with null', async () => {
    await patch({ language: null })
    expect(mockUpdatePortalUser).toHaveBeenCalledWith(principalId, { language: null })
  })

  it('refuses a language the product does not have, or a regional tag', async () => {
    for (const language of ['eo', 'de-DE']) {
      const res = await patch({ language })
      expect(res.status).toBe(400)
    }
    expect(mockUpdatePortalUser).not.toHaveBeenCalled()
  })
})
