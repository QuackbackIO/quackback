import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PostId, PrincipalId } from '@quackback/ids'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

const mockWithApiKeyAuth = vi.fn()
const mockUpdatePost = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: vi.fn(() => (opts: unknown) => ({ options: opts })),
}))
vi.mock('@/lib/server/domains/api/auth', async (original) => ({
  ...(await original<typeof import('@/lib/server/domains/api/auth')>()),
  withApiKeyAuth: (...args: unknown[]) => mockWithApiKeyAuth(...args),
}))
const mockAssertValid = vi.fn()
vi.mock('@/lib/server/domains/posts/post.service', () => ({
  updatePost: (...args: unknown[]) => mockUpdatePost(...args),
  assertPostUpdateValid: (...args: unknown[]) => mockAssertValid(...args),
}))
const mockChangeStatus = vi.fn()
vi.mock('@/lib/server/domains/posts/post.status', () => ({
  changeStatus: (...args: unknown[]) => mockChangeStatus(...args),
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

import { Route } from '../$postId'

type RouteOpts = { server: { handlers: { PATCH: (...args: unknown[]) => Promise<Response> } } }
const PATCH = (Route as unknown as { options: RouteOpts }).options.server.handlers.PATCH

const POST_ID = 'post_01kqhxq697fvgat0h1abc12345' as unknown as PostId
const STATUS_ID = 'post_status_01kqhxq697fvgat0h1abc12345'
const KEY_PRINCIPAL = 'principal_01kqhxq697fvgat0fn8rr1r7ew' as unknown as PrincipalId
const ALL_POST_PERMISSIONS: PermissionKey[] = [
  PERMISSIONS.POST_VIEW_PRIVATE,
  PERMISSIONS.POST_EDIT,
  PERMISSIONS.POST_SET_STATUS,
  PERMISSIONS.POST_SET_TAGS,
  PERMISSIONS.POST_SET_OWNER,
]

function keyAuth(scopes: string[] | null, permissions = ALL_POST_PERMISSIONS) {
  return {
    principalId: KEY_PRINCIPAL,
    role: 'admin',
    importMode: false,
    permissions: new Set(permissions),
    apiKey: { name: 'Key', scopes },
  }
}

function patch(body: unknown) {
  return PATCH({
    request: new Request(`http://test/api/v1/posts/${POST_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    params: { postId: POST_ID },
  })
}

const post = {
  id: POST_ID,
  title: 'A secret idea',
  content: '',
  contentJson: null,
  voteCount: 1,
  boardId: 'board_01kqhxq697fvgat0h1abc12345',
  statusId: null,
  ownerPrincipalId: null,
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
}

describe('PATCH /api/v1/posts/:postId', () => {
  beforeEach(() => {
    mockWithApiKeyAuth.mockReset()
    mockUpdatePost.mockReset()
    mockUpdatePost.mockResolvedValue(post)
    mockChangeStatus.mockReset()
    mockAssertValid.mockReset()
    mockAssertValid.mockResolvedValue(undefined)
    mockChangeStatus.mockResolvedValue({ ...post, statusId: STATUS_ID })
  })

  it.each([[{}], [{ boardId: 'board_01kqhxq697fvgat0h1abc12345' }]])(
    'refuses a key without the feedback scopes a body with no field (%j) and returns no post',
    async (body) => {
      mockWithApiKeyAuth.mockResolvedValue(keyAuth(['read:chat']))
      const res = await patch(body)
      expect(res.status).toBe(403)
      expect(await res.text()).not.toContain('A secret idea')
      expect(mockUpdatePost).not.toHaveBeenCalled()
    }
  )

  it('refuses a read-only key a body with no field', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['read:feedback']))
    const res = await patch({})
    expect(res.status).toBe(403)
    expect(mockUpdatePost).not.toHaveBeenCalled()
  })

  it('answers a writer a body with no field as a bad request, not the post', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    const res = await patch({})
    expect(res.status).toBe(400)
    expect(await res.text()).not.toContain('A secret idea')
    expect(mockUpdatePost).not.toHaveBeenCalled()
  })

  it('refuses a caller who can set a status but cannot read the post', async () => {
    mockWithApiKeyAuth.mockResolvedValue(
      keyAuth(null, [PERMISSIONS.POST_SET_STATUS, PERMISSIONS.POST_SET_TAGS])
    )
    const res = await patch({ tagIds: [] })
    expect(res.status).toBe(403)
    expect(mockUpdatePost).not.toHaveBeenCalled()
  })

  it('names the field permission first when the caller lacks it', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['read:feedback']))
    const res = await patch({ tagIds: [] })
    expect(res.status).toBe(403)
    expect((await res.json()).error.message).toBe(
      "This API key is missing the 'write:feedback' scope required by 'post.set_tags'"
    )
  })

  it.each(['', 'garbage', 'post_01kqhxq697fvgat0h1abc12345'])(
    'refuses an owner that is not a principal id (%j) before anything is written',
    async (ownerPrincipalId) => {
      mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
      const res = await patch({ ownerPrincipalId })
      expect(res.status).toBe(400)
      expect((await res.json()).error.message).toBe('Invalid owner principal ID format')
      expect(mockUpdatePost).not.toHaveBeenCalled()
    }
  )

  it('passes a null owner on as null (clear the owner) and a principal id as given', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    expect((await patch({ ownerPrincipalId: null })).status).toBe(200)
    expect(mockUpdatePost.mock.calls[0]?.[1]).toMatchObject({ ownerPrincipalId: null })
    expect((await patch({ ownerPrincipalId: KEY_PRINCIPAL })).status).toBe(200)
    expect(mockUpdatePost.mock.calls[1]?.[1]).toMatchObject({ ownerPrincipalId: KEY_PRINCIPAL })
    // A body that does not name the owner leaves it alone.
    expect((await patch({ title: 'Renamed' })).status).toBe(200)
    expect(mockUpdatePost.mock.calls[2]?.[1].ownerPrincipalId).toBeUndefined()
  })

  it('updates and returns the post for a writer', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    const res = await patch({ title: 'Renamed' })
    expect(res.status).toBe(200)
    expect((await res.json()).data.id).toBe(POST_ID)
    expect(mockUpdatePost).toHaveBeenCalledOnce()
  })

  it('refuses a comment without a status change, and writes nothing', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    const res = await patch({ title: 'Renamed', comment: 'Hello' })
    expect(res.status).toBe(400)
    expect(mockUpdatePost).not.toHaveBeenCalled()
    expect(mockChangeStatus).not.toHaveBeenCalled()
  })

  it('passes notifySubscribers false with a status change', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    const res = await patch({ statusId: STATUS_ID, notifySubscribers: false })
    expect(res.status).toBe(200)
    expect(mockUpdatePost).toHaveBeenCalledWith(
      POST_ID,
      expect.objectContaining({ statusId: STATUS_ID }),
      expect.objectContaining({ principalId: KEY_PRINCIPAL }),
      {
        notifySubscribers: false,
        attachmentSender: { principalId: KEY_PRINCIPAL, canAttachAnyFile: true },
      }
    )
  })

  it('changes the status with the comment, posted as the key, and nothing else', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    const res = await patch({ statusId: STATUS_ID, comment: 'Shipping soon' })
    expect(res.status).toBe(200)
    expect((await res.json()).data.statusId).toBe(STATUS_ID)
    expect(mockChangeStatus).toHaveBeenCalledWith(
      POST_ID,
      STATUS_ID,
      expect.objectContaining({ principalId: KEY_PRINCIPAL }),
      expect.objectContaining({
        notifySubscribers: undefined,
        comment: expect.objectContaining({
          content: 'Shipping soon',
          author: expect.objectContaining({ principalId: KEY_PRINCIPAL, role: 'admin' }),
          actor: expect.objectContaining({ principalId: KEY_PRINCIPAL, principalType: 'service' }),
        }),
      })
    )
    expect(mockUpdatePost).not.toHaveBeenCalled()
  })

  it('hands a combined edit to one writer', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    const res = await patch({ statusId: STATUS_ID, comment: 'Shipping soon', title: 'Renamed' })
    expect(res.status).toBe(200)
    expect(mockChangeStatus).not.toHaveBeenCalled()
    expect(mockUpdatePost).toHaveBeenCalledWith(
      POST_ID,
      expect.objectContaining({ title: 'Renamed', statusId: STATUS_ID }),
      expect.anything(),
      expect.objectContaining({
        statusComment: expect.objectContaining({ content: 'Shipping soon' }),
      })
    )
  })

  it('refuses a status change with a comment when another field is invalid, before writing or sending anything', async () => {
    const { ValidationError } = await import('@/lib/shared/errors')
    mockAssertValid.mockRejectedValue(
      new ValidationError('INVALID_OWNER', 'A post owner must be a teammate')
    )
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    const res = await patch({
      statusId: STATUS_ID,
      comment: 'Shipping soon',
      ownerPrincipalId: 'principal_01kqhxq697fvgat0h1abc12345',
    })
    expect(res.status).toBe(400)
    expect(mockChangeStatus).not.toHaveBeenCalled()
    expect(mockUpdatePost).not.toHaveBeenCalled()
  })

  it('checks the other fields before the status change with a comment', async () => {
    mockWithApiKeyAuth.mockResolvedValue(keyAuth(['write:feedback']))
    await patch({ statusId: STATUS_ID, comment: 'Shipping soon', title: 'Renamed' })
    expect(mockAssertValid).toHaveBeenCalledWith(
      POST_ID,
      expect.objectContaining({ title: 'Renamed', statusId: STATUS_ID }),
      { principalId: KEY_PRINCIPAL, canAttachAnyFile: true }
    )
    expect(mockAssertValid.mock.invocationCallOrder[0]).toBeLessThan(
      mockUpdatePost.mock.invocationCallOrder[0]!
    )
  })
})
