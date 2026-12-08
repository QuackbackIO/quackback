/**
 * add_comment and update_comment take `fileIds`: files uploaded with
 * upload_file (or the REST API), attached by the caller under the same rules
 * as everywhere else.
 */
import { describe, expect, it, vi, beforeEach } from 'vitest'
import type { CallToolResult } from '@modelcontextprotocol/server'

const mockCreateComment = vi.fn()
vi.mock('@/lib/server/domains/comments/comment.service', () => ({
  createComment: (...args: unknown[]) => mockCreateComment(...args),
  deleteComment: vi.fn(),
}))
const mockUserEditComment = vi.fn()
vi.mock('@/lib/server/domains/comments/comment.permissions', () => ({
  userEditComment: (...args: unknown[]) => mockUserEditComment(...args),
}))
vi.mock('@/lib/server/domains/comments/comment.reactions', () => ({
  addReaction: vi.fn(),
  removeReaction: vi.fn(),
}))
vi.mock('@/lib/server/domains/principals/blocking', () => ({
  assertNotBlocked: vi.fn(async () => undefined),
}))
vi.mock('@/lib/server/domains/posts/post.access', () => ({
  assertCommentViewable: vi.fn(async () => undefined),
}))
vi.mock('@/lib/server/domains/segments/segment-membership.service', () => ({
  segmentIdsForPrincipal: async () => new Set(),
}))

import { registerCommentTools } from '../comments'
import type { McpAuthContext } from '../../types'

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>

function collect(auth: McpAuthContext): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const fakeServer = {
    registerTool: (name: string, _config: unknown, handler: Handler) => {
      handlers.set(name, handler)
    },
  }
  registerCommentTools(fakeServer as never, auth)
  return handlers
}

const teamAuth = {
  principalId: 'principal_james',
  userId: 'user_1',
  name: 'James',
  email: 'james@quackback.io',
  role: 'admin' as const,
  authMethod: 'oauth' as const,
  scopes: ['write:feedback'],
} as unknown as McpAuthContext
const portalAuth = {
  ...teamAuth,
  principalId: 'principal_carl',
  role: 'user' as const,
} as unknown as McpAuthContext

const parse = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text)
const attachment = {
  fileId: 'file_1',
  url: '/api/storage/attachments/secret?read=token',
  name: 'a.txt',
  contentType: 'text/plain',
  size: 1,
  family: 'text',
  preview: { thumbKey: 'attachments/secret.thumb.webp' },
}

beforeEach(() => {
  vi.clearAllMocks()
  mockCreateComment.mockResolvedValue({
    comment: {
      id: 'post_comment_1',
      postId: 'post_1',
      content: 'Hi',
      parentId: null,
      isPrivate: false,
      isTeamMember: true,
      createdAt: '2026-12-07T00:00:00.000Z',
      attachments: [attachment],
    },
    post: { id: 'post_1', title: 'T', boardSlug: 'b' },
  })
  mockUserEditComment.mockResolvedValue({
    id: 'post_comment_1',
    postId: 'post_1',
    content: 'Hi',
    attachments: [attachment],
  })
})

describe('add_comment fileIds', () => {
  it('passes fileIds through as the files the comment carries, attached by the caller', async () => {
    const out = await collect(teamAuth).get('add_comment')!({
      postId: 'post_1',
      content: 'Hi',
      fileIds: ['file_1', 'file_2'],
    })
    expect(out.isError).not.toBe(true)
    const [input, , , options] = mockCreateComment.mock.calls[0]
    expect(input.attachments).toEqual([{ fileId: 'file_1' }, { fileId: 'file_2' }])
    expect(options.attachmentSender).toEqual({
      principalId: 'principal_james',
      canAttachAnyFile: true,
    })
    // The answer names the files by stable link, never by where they are stored.
    expect(parse(out).attachments).toEqual([
      { fileId: 'file_1', url: '/api/files/comment/post_comment_1/file_1' },
    ])
    expect(JSON.stringify(parse(out))).not.toContain('secret')
  })

  it('a portal user attaches only their own uploads; no fileIds means no attachments', async () => {
    await collect(portalAuth).get('add_comment')!({
      postId: 'post_1',
      content: 'Hi',
      fileIds: ['file_1'],
    })
    expect(mockCreateComment.mock.calls[0][3].attachmentSender).toEqual({
      principalId: 'principal_carl',
      canAttachAnyFile: false,
    })
    await collect(portalAuth).get('add_comment')!({ postId: 'post_1', content: 'Hi' })
    expect(mockCreateComment.mock.calls[1][0].attachments).toBeUndefined()
  })
})

describe('update_comment fileIds', () => {
  const edit = (args: Record<string, unknown>) =>
    collect(teamAuth).get('update_comment')!({
      commentId: 'post_comment_1',
      content: 'Hi',
      ...args,
    })

  it('leaves the files alone when fileIds is omitted', async () => {
    await edit({})
    expect(mockUserEditComment.mock.calls[0][3]?.attachments).toBeUndefined()
  })

  it('replaces the set, and clears it with an empty list', async () => {
    const out = await edit({ fileIds: ['file_1'] })
    expect(mockUserEditComment.mock.calls[0][3]).toMatchObject({
      attachments: [{ fileId: 'file_1' }],
      attachmentSender: { principalId: 'principal_james', canAttachAnyFile: true },
    })
    expect(parse(out).attachments[0].url).toBe('/api/files/comment/post_comment_1/file_1')
    expect(JSON.stringify(parse(out))).not.toContain('secret')

    await edit({ fileIds: [] })
    expect(mockUserEditComment.mock.calls[1][3].attachments).toEqual([])
  })
})
