/**
 * The admin post composer's server functions take `attachments`: the caller's
 * own uploads, even when writing for another author, and an attachment
 * refusal comes back as a value the composer can word.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PostId, PrincipalId } from '@quackback/ids'
import { ValidationError } from '@/lib/shared/errors'

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    const chain = {
      validator: () => chain,
      // The handler itself, so a test calls the server function directly.
      handler: (fn: unknown) => fn,
    }
    return chain
  },
}))
vi.mock('@tanstack/react-start/server', () => ({ getRequestHeaders: () => new Headers() }))

const auth = {
  principal: { id: 'principal_admin' as PrincipalId, role: 'admin', type: 'user' },
  user: { id: 'user_admin', email: 'admin@acme.test', name: 'Ada' },
  permissions: [],
}
vi.mock('../auth-helpers', () => ({
  requireAuth: vi.fn(async () => auth),
  policyActorFromAuth: vi.fn(async () => ({ principalId: auth.principal.id })),
}))
vi.mock('@/lib/server/policy/authorize', () => ({ can: () => true }))
vi.mock('@/lib/server/domains/principals/principal.service', () => ({
  getMemberById: vi.fn(async (id: PrincipalId) => ({ id, displayName: 'Customer' })),
}))

const service = vi.hoisted(() => ({ createPost: vi.fn(), updatePost: vi.fn() }))
vi.mock('@/lib/server/domains/posts/post.service', () => service)

const POST_ID = 'post_1' as PostId
const savedPost = {
  id: POST_ID,
  title: 'Crash',
  createdAt: new Date(),
  updatedAt: new Date(),
  deletedAt: null,
  attachments: null,
}

const { createPostFn, updatePostFn } = await import('../posts')
type Fn = (args: { data: Record<string, unknown> }) => Promise<unknown>

beforeEach(() => {
  service.createPost.mockReset().mockResolvedValue(savedPost)
  service.updatePost.mockReset().mockResolvedValue(savedPost)
})

describe('admin post composer attachments', () => {
  it("creates a post for another author with the caller's own uploads", async () => {
    await (createPostFn as unknown as Fn)({
      data: {
        title: 'Crash',
        boardId: 'board_1',
        authorPrincipalId: 'principal_customer',
        attachments: [{ fileId: 'file_1' }],
      },
    })

    const [input, author, options] = service.createPost.mock.calls[0]!
    expect(input.attachments).toEqual([{ fileId: 'file_1' }])
    expect(author.principalId).toBe('principal_customer')
    expect(options.attachmentSender).toEqual({
      principalId: 'principal_admin',
      canAttachAnyFile: false,
    })
  })

  it('sends the whole set on edit, as the caller', async () => {
    await (updatePostFn as unknown as Fn)({
      data: { id: POST_ID, title: 'Crash', attachments: [] },
    })

    const [, input, , options] = service.updatePost.mock.calls[0]!
    expect(input.attachments).toEqual([])
    expect(options.attachmentSender).toEqual({
      principalId: 'principal_admin',
      canAttachAnyFile: false,
    })
  })

  it('answers an attachment refusal as a value', async () => {
    service.createPost.mockRejectedValue(
      new ValidationError('FILE_EXPIRED', 'This file is no longer available. Attach it again.')
    )
    await expect(
      (createPostFn as unknown as Fn)({
        data: { title: 'Crash', boardId: 'board_1', attachments: [{ fileId: 'file_1' }] },
      })
    ).resolves.toMatchObject({ ok: false, code: 'FILE_EXPIRED' })

    service.updatePost.mockRejectedValue(new ValidationError('NOT_ATTACHMENTS', 'Other'))
    await expect(
      (updatePostFn as unknown as Fn)({ data: { id: POST_ID, attachments: [] } })
    ).rejects.toMatchObject({ code: 'NOT_ATTACHMENTS' })
  })
})
