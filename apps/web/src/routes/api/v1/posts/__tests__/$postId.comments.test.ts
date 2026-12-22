import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PrincipalId, PostId } from '@quackback/ids'

const mockWithApiKeyAuth = vi.fn()
const mockCreateComment = vi.fn()
const readThread = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/domains/posts/post.query', () => ({ getCommentsWithReplies: readThread }))
const mockPrincipalFindFirst = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/api/auth')>()),
  withApiKeyAuth: (...args: unknown[]) => mockWithApiKeyAuth(...args),
}))
vi.mock('@/lib/server/domains/comments/comment.service', () => ({
  createComment: (...args: unknown[]) => mockCreateComment(...args),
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
  segmentIdsForPrincipal: vi.fn().mockResolvedValue(new Set()),
}))

import { Route } from '../$postId.comments'

type RouteOpts = {
  server: {
    handlers: {
      GET: (...args: unknown[]) => Promise<Response>
      POST: (...args: unknown[]) => Promise<Response>
    }
  }
}
const POST = (Route as unknown as { options: RouteOpts }).options.server.handlers.POST

const ADMIN_KEY_PRINCIPAL = 'principal_01kqhxq697fvgat0fn8rr1r7ew' as unknown as PrincipalId
const OVERRIDE_PRINCIPAL = 'principal_01kqhxq697fvgat0fvps13rmy2' as unknown as PrincipalId
const SERVICE_PRINCIPAL = 'principal_01kqhxq697fvgat0g3rfzp3971' as unknown as PrincipalId
const POST_ID = 'post_01kqhxq697fvgat0h1abc12345' as unknown as PostId

const adminAuth = {
  principalId: ADMIN_KEY_PRINCIPAL,
  role: 'admin',
  importMode: false,
  permissions: new Set(['post.set_author']),
  apiKey: { scopes: ['write:feedback'] },
}
const memberAuth = { principalId: ADMIN_KEY_PRINCIPAL, role: 'member', importMode: false }

const apiKeyHolderRecord = {
  id: ADMIN_KEY_PRINCIPAL,
  displayName: 'API Key',
  role: 'admin',
  type: 'service',
  user: { id: null, name: 'API Key', email: null },
}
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

const fakeComment = {
  id: 'comment_01kqhxq697fvgat0h1xyz12345',
  postId: POST_ID,
  parentId: null,
  content: 'Hello',
  principalId: OVERRIDE_PRINCIPAL,
  isTeamMember: false,
  isPrivate: false,
  createdAt: new Date(),
}

function makeRequest(body: Record<string, unknown>): Request {
  return new Request(`http://test/api/v1/posts/${POST_ID}/comments`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

it('uses the effective grants of the key reading the thread', async () => {
  const permissions = new Set(['post.view_private'])
  mockWithApiKeyAuth.mockResolvedValueOnce({ ...adminAuth, permissions })
  readThread.mockResolvedValueOnce([])
  const { GET } = (Route as unknown as { options: RouteOpts }).options.server.handlers
  const response = await GET({
    request: new Request('http://localhost/api/v1/posts/' + POST_ID + '/comments'),
    params: { postId: POST_ID },
  })
  expect(response.status).toBe(200)
  expect(readThread).toHaveBeenCalledWith(POST_ID, ADMIN_KEY_PRINCIPAL, permissions)
})

describe('POST /api/v1/posts/:postId/comments authorPrincipalId override', () => {
  beforeEach(() => {
    mockWithApiKeyAuth.mockReset()
    mockCreateComment.mockReset()
    mockPrincipalFindFirst.mockReset()
    mockCreateComment.mockResolvedValue({ comment: fakeComment })
  })

  it('refuses an author override without the live grant even on the admin preset', async () => {
    mockWithApiKeyAuth.mockResolvedValue({ ...adminAuth, permissions: new Set() })
    const res = await POST({
      request: makeRequest({ content: 'Hello', authorPrincipalId: OVERRIDE_PRINCIPAL }),
      params: { postId: POST_ID },
    })
    expect(res.status).toBe(403)
    expect(mockCreateComment).not.toHaveBeenCalled()
  })

  it('attributes to the override principal for an admin caller', async () => {
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    // First call: author (override), second call: caller (for principalType lookup)
    mockPrincipalFindFirst
      .mockResolvedValueOnce(userPrincipalRecord)
      .mockResolvedValueOnce(apiKeyHolderRecord)
    const res = await POST({
      request: makeRequest({ content: 'Hello', authorPrincipalId: OVERRIDE_PRINCIPAL }),
      params: { postId: POST_ID },
    })
    expect(res.status).toBe(201)
    const author = mockCreateComment.mock.calls[0][1]
    expect(author.principalId).toBe(OVERRIDE_PRINCIPAL)
    expect(author.role).toBe('user')
    expect(author.email).toBe('uv@example.com')
  })

  it('callerActor principalType reflects the caller, not the override author', async () => {
    // Regression guard for Fix 3: the API key holder is a service principal;
    // the override author is a user. callerActor must carry the service type.
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    // First call: author (user type), second call: caller (service type)
    mockPrincipalFindFirst
      .mockResolvedValueOnce(userPrincipalRecord)
      .mockResolvedValueOnce(apiKeyHolderRecord)
    await POST({
      request: makeRequest({ content: 'Hello', authorPrincipalId: OVERRIDE_PRINCIPAL }),
      params: { postId: POST_ID },
    })
    const callerActor = mockCreateComment.mock.calls[0][2]
    expect(callerActor.principalType).toBe('service')
    expect(callerActor.principalId).toBe(ADMIN_KEY_PRINCIPAL)
  })

  it.each([{ authorPrincipalId: OVERRIDE_PRINCIPAL }, { createdAt: '2024-02-01T12:00:00Z' }])(
    'rejects unauthorized import metadata %o instead of silently replacing it',
    async (metadata) => {
      mockWithApiKeyAuth.mockResolvedValue(memberAuth)
      const response = await POST({
        request: makeRequest({ content: 'Example', ...metadata }),
        params: { postId: POST_ID },
      })
      expect(response.status).toBe(403)
      expect(mockCreateComment).not.toHaveBeenCalled()
    }
  )

  it('returns 404 when authorPrincipalId does not exist', async () => {
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    mockPrincipalFindFirst.mockResolvedValue(null)
    const res = await POST({
      request: makeRequest({ content: 'Hello', authorPrincipalId: OVERRIDE_PRINCIPAL }),
      params: { postId: POST_ID },
    })
    expect(res.status).toBe(404)
    const json = await res.json()
    // handleDomainError normalises PRINCIPAL_NOT_FOUND → NOT_FOUND in the response body
    expect(json.error.code).toBe('NOT_FOUND')
    expect(mockCreateComment).not.toHaveBeenCalled()
  })

  it('returns 400 when authorPrincipalId points at a service principal', async () => {
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    mockPrincipalFindFirst.mockResolvedValue(servicePrincipalRecord)
    const res = await POST({
      request: makeRequest({ content: 'Hello', authorPrincipalId: SERVICE_PRINCIPAL }),
      params: { postId: POST_ID },
    })
    expect(res.status).toBe(400)
    const json = await res.json()
    // handleDomainError normalises INVALID_AUTHOR (a ValidationError) → VALIDATION_ERROR in the response body
    expect(json.error.code).toBe('VALIDATION_ERROR')
    expect(mockCreateComment).not.toHaveBeenCalled()
  })

  it('returns 400 for a malformed authorPrincipalId', async () => {
    mockWithApiKeyAuth.mockResolvedValue(adminAuth)
    const res = await POST({
      request: makeRequest({ content: 'Hello', authorPrincipalId: 'not-a-typeid' }),
      params: { postId: POST_ID },
    })
    expect(res.status).toBe(400)
    const json = await res.json()
    expect(json.error.code).toBe('VALIDATION_ERROR')
    expect(mockCreateComment).not.toHaveBeenCalled()
  })
})
