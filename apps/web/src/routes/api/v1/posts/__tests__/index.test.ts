import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BoardId, PrincipalId } from '@quackback/ids'

const mockWithApiKeyAuth = vi.fn()
const mockCreatePost = vi.fn()
const mockPrincipalFindFirst = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/api/auth')>()),
  withApiKeyAuth: (...args: unknown[]) => mockWithApiKeyAuth(...args),
}))
vi.mock('@/lib/server/domains/posts/post.service', () => ({
  createPost: (...args: unknown[]) => mockCreatePost(...args),
}))
vi.mock('@/lib/server/db', async (importOriginal) => ({
  // Spread the real db module so tables/operators stay current; override only what this suite drives.
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: {
    query: {
      principal: { findFirst: (...args: unknown[]) => mockPrincipalFindFirst(...args) },
    },
  },
  eq: vi.fn(),
}))
vi.mock('@/lib/server/domains/segments/segment-membership.service', () => ({
  segmentIdsForPrincipal: vi.fn(async () => new Set()),
}))

import { Route } from '../index'

type RouteOpts = { server: { handlers: { POST: (...args: unknown[]) => Promise<Response> } } }
const POST = (Route as unknown as { options: RouteOpts }).options.server.handlers.POST

const ADMIN_KEY_PRINCIPAL = 'principal_01kqhxq697fvgat0fn8rr1r7ew' as unknown as PrincipalId
const OVERRIDE_PRINCIPAL = 'principal_01kqhxq697fvgat0fvps13rmy2' as unknown as PrincipalId
const SERVICE_PRINCIPAL = 'principal_01kqhxq697fvgat0g3rfzp3971' as unknown as PrincipalId
const BOARD_ID = 'board_01kqhxq697fvgat0geegv834v0' as unknown as BoardId

const adminAuth = {
  principalId: ADMIN_KEY_PRINCIPAL,
  role: 'admin',
  importMode: false,
  permissions: new Set(['post.set_author']),
  apiKey: { scopes: ['write:feedback'] },
}
const memberAuth = { principalId: ADMIN_KEY_PRINCIPAL, role: 'member', importMode: false }

const userPrincipalRecord = {
  id: OVERRIDE_PRINCIPAL,
  displayName: null,
  role: 'user',
  type: 'user',
  user: { id: 'user_uv', name: 'UV User', email: 'uv@example.com' },
}
const servicePrincipalRecord = {
  id: SERVICE_PRINCIPAL,
  displayName: 'Other API Key',
  role: 'admin',
  type: 'service',
  user: null,
}

function makeRequest(body: Record<string, unknown>): Request {
  return new Request('http://test/api/v1/posts', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('POST /api/v1/posts authorPrincipalId override', () => {
  beforeEach(() => {
    mockWithApiKeyAuth.mockReset()
    mockCreatePost.mockReset()
    mockPrincipalFindFirst.mockReset()
    mockCreatePost.mockResolvedValue({
      id: 'post_new',
      title: 'T',
      content: 'C',
      voteCount: 1,
      boardId: BOARD_ID,
      statusId: 'post_status_open',
      createdAt: new Date(),
      updatedAt: new Date(),
    })
  })

  it('refuses an author override without the live grant even on the admin preset', async () => {
    mockWithApiKeyAuth.mockResolvedValue({ ...adminAuth, permissions: new Set() })
    const res = await POST({
      request: makeRequest({
        boardId: BOARD_ID,
        title: 'T',
        content: 'Hello',
        authorPrincipalId: OVERRIDE_PRINCIPAL,
      }),
    })
    expect(res.status).toBe(403)
    expect(mockCreatePost).not.toHaveBeenCalled()
  })

  it('attributes to the override principal for an admin caller', async () => {
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    mockPrincipalFindFirst.mockResolvedValue(userPrincipalRecord)
    const res = await POST({
      request: makeRequest({
        boardId: BOARD_ID,
        title: 'T',
        content: 'C',
        authorPrincipalId: OVERRIDE_PRINCIPAL,
      }),
    })
    expect(res.status).toBe(201)
    const author = mockCreatePost.mock.calls[0][1]
    expect(author.principalId).toBe(OVERRIDE_PRINCIPAL)
    expect(author.email).toBe('uv@example.com')
  })

  it.each([{ authorPrincipalId: OVERRIDE_PRINCIPAL }, { createdAt: '2024-02-01T12:00:00Z' }])(
    'rejects unauthorized import metadata %o instead of silently replacing it',
    async (metadata) => {
      mockWithApiKeyAuth.mockResolvedValue(memberAuth)
      const response = await POST({
        request: makeRequest({ boardId: BOARD_ID, title: 'Test', content: 'Example', ...metadata }),
      })
      expect(response.status).toBe(403)
      expect(mockCreatePost).not.toHaveBeenCalled()
    }
  )

  it('returns 404 when authorPrincipalId does not exist', async () => {
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    mockPrincipalFindFirst.mockResolvedValue(null)
    const res = await POST({
      request: makeRequest({
        boardId: BOARD_ID,
        title: 'T',
        content: 'C',
        authorPrincipalId: OVERRIDE_PRINCIPAL,
      }),
    })
    expect(res.status).toBe(404)
    const json = await res.json()
    // handleDomainError normalises PRINCIPAL_NOT_FOUND → NOT_FOUND in the response body
    expect(json.error.code).toBe('NOT_FOUND')
    expect(mockCreatePost).not.toHaveBeenCalled()
  })

  it('returns 400 when authorPrincipalId points at a service principal', async () => {
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    mockPrincipalFindFirst.mockResolvedValue(servicePrincipalRecord)
    const res = await POST({
      request: makeRequest({
        boardId: BOARD_ID,
        title: 'T',
        content: 'C',
        authorPrincipalId: SERVICE_PRINCIPAL,
      }),
    })
    expect(res.status).toBe(400)
    const json = await res.json()
    // handleDomainError normalises INVALID_AUTHOR (a ValidationError) → VALIDATION_ERROR in the response body
    expect(json.error.code).toBe('VALIDATION_ERROR')
    expect(mockCreatePost).not.toHaveBeenCalled()
  })

  it('returns 400 for a malformed authorPrincipalId', async () => {
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    const res = await POST({
      request: makeRequest({
        boardId: BOARD_ID,
        title: 'T',
        content: 'C',
        authorPrincipalId: 'not-a-typeid',
      }),
    })
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error.code).toBe('VALIDATION_ERROR')
    expect(mockCreatePost).not.toHaveBeenCalled()
  })
})
