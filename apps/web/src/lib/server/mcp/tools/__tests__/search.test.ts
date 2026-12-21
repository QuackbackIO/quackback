import { describe, expect, it, vi, beforeEach } from 'vitest'
import { checkedAgainstOutputSchema } from './output-schema-check'
import type { CallToolResult } from '@modelcontextprotocol/server'
import { createId } from '@quackback/ids'

const mockListInboxPosts = vi.fn()
vi.mock('@/lib/server/domains/posts/post.inbox', () => ({
  listInboxPosts: (...args: unknown[]) => mockListInboxPosts(...args),
}))
vi.mock('@/lib/server/domains/posts/post.query', () => ({
  getPostWithDetails: vi.fn(),
  getCommentsWithReplies: vi.fn(),
}))
vi.mock('@/lib/server/domains/posts/post.merge', () => ({
  getMergedPosts: vi.fn(),
}))
vi.mock('@/lib/server/domains/changelog/changelog.service', () => ({
  getChangelogById: vi.fn(),
}))
vi.mock('@/lib/server/domains/changelog/changelog.query', () => ({
  listChangelogs: vi.fn(),
}))
vi.mock('@/lib/server/domains/settings/section-links', () => ({
  getSectionOrigins: async () => ({
    primary: 'https://acme.example.com',
    feedback: 'https://ideas.acme.com',
    roadmap: 'https://acme.example.com',
    changelog: 'https://acme.example.com',
    help: 'https://acme.example.com',
    support: 'https://acme.example.com',
    status: 'https://acme.example.com',
  }),
}))
vi.mock('@/lib/server/domains/help-center/help-center.service', () => ({
  listArticles: vi.fn(),
  getArticleById: vi.fn(),
  getCategoryById: vi.fn(),
}))

import { registerSearchTools, resolvePostAuthorFilter } from '../search'
import type { McpAuthContext } from '../../types'

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>

function collect(auth: McpAuthContext): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const fakeServer = {
    registerTool: (name: string, config: unknown, handler: Handler) => {
      handlers.set(name, checkedAgainstOutputSchema(config, handler))
    },
  }
  registerSearchTools(fakeServer as never, auth)
  return handlers
}

const teamAuth = {
  principalId: 'principal_james',
  userId: 'user_1',
  name: 'James',
  email: 'james@quackback.io',
  role: 'admin' as const,
  authMethod: 'oauth' as const,
  scopes: ['read:feedback'],
} as unknown as McpAuthContext

beforeEach(() => {
  vi.clearAllMocks()
  mockListInboxPosts.mockResolvedValue({ items: [], nextCursor: null, hasMore: false })
})

describe('resolvePostAuthorFilter', () => {
  it('maps "me" on principal id or email to the authenticated teammate', () => {
    expect(
      resolvePostAuthorFilter({ authorPrincipalId: 'me' }, { principalId: 'principal_james' })
    ).toEqual({ authorId: 'principal_james' })
    expect(
      resolvePostAuthorFilter({ authorEmail: 'me' }, { principalId: 'principal_james' })
    ).toEqual({ authorId: 'principal_james' })
  })

  it('passes through an explicit TypeID or email', () => {
    expect(
      resolvePostAuthorFilter(
        { authorPrincipalId: 'principal_other' },
        { principalId: 'principal_james' }
      )
    ).toEqual({ authorId: 'principal_other' })
    expect(
      resolvePostAuthorFilter({ authorEmail: 'ada@acme.com' }, { principalId: 'principal_james' })
    ).toEqual({ authorEmail: 'ada@acme.com' })
  })
})

describe('search MCP tool', () => {
  it('filters posts to the authenticated teammate when authorPrincipalId is "me"', async () => {
    await collect(teamAuth).get('search')!({
      entity: 'posts',
      authorPrincipalId: 'me',
      sort: 'newest',
      showDeleted: false,
      limit: 20,
    })
    expect(mockListInboxPosts).toHaveBeenCalledWith(
      expect.objectContaining({ authorId: 'principal_james' })
    )
  })

  it('filters posts by author email when authorEmail is set', async () => {
    await collect(teamAuth).get('search')!({
      entity: 'posts',
      authorEmail: 'ada@acme.com',
      sort: 'newest',
      showDeleted: false,
      limit: 20,
    })
    expect(mockListInboxPosts).toHaveBeenCalledWith(
      expect.objectContaining({ authorEmail: 'ada@acme.com' })
    )
  })

  it("links each post at the feedback section's own host", async () => {
    mockListInboxPosts.mockResolvedValue({
      items: [
        {
          id: 'post_1',
          title: 'Dark mode',
          content: '',
          board: { slug: 'ideas', name: 'Ideas' },
          voteCount: 0,
          commentCount: 0,
        },
      ],
      nextCursor: null,
      hasMore: false,
    })
    const result = await collect(teamAuth).get('search')!({
      entity: 'posts',
      sort: 'newest',
      showDeleted: false,
      limit: 20,
    })
    const text = (result.content[0] as { text: string }).text
    expect(text).toContain('https://ideas.acme.com/b/ideas/posts/post_1')
  })
})

describe('get_details MCP tool', () => {
  const POST = createId('post')
  it("returns a post's files and each comment's, by stable link and without their names", async () => {
    const query = await import('@/lib/server/domains/posts/post.query')
    const merge = await import('@/lib/server/domains/posts/post.merge')
    const stored = (fileId: string) => ({
      fileId,
      url: '',
      name: 'customer named this.png',
      contentType: 'image/png',
      size: 3,
      family: 'image',
      preview: { thumbKey: 'attachments/secret.thumb.webp' },
    })
    const comment = (id: string, fileId: string, replies: unknown[] = []) => ({
      id,
      postId: POST,
      parentId: null,
      content: 'See this',
      contentJson: null,
      authorName: 'Cass',
      principalId: 'principal_cass',
      isTeamMember: false,
      isPrivate: false,
      createdAt: new Date('2026-01-01'),
      deletedAt: null,
      attachments: [stored(fileId)],
      replies,
      reactions: [],
    })
    vi.mocked(query.getPostWithDetails).mockResolvedValue({
      id: POST,
      title: 'T',
      content: 'c',
      contentJson: null,
      voteCount: 0,
      commentCount: 2,
      boardId: 'board_1',
      tags: [],
      pinnedComment: null,
      attachments: [stored('file_p')],
      createdAt: new Date('2026-01-01'),
      updatedAt: new Date('2026-01-01'),
    } as never)
    vi.mocked(query.getCommentsWithReplies).mockResolvedValue([
      comment('post_comment_a', 'file_c', [comment('post_comment_b', 'file_r')]),
    ] as never)
    vi.mocked(merge.getMergedPosts).mockResolvedValue([])

    const permissions = new Set([
      'post.view_private',
      'comment.view_private',
      'comment.moderate',
    ] as const)
    const result = await collect({ ...teamAuth, permissions }).get('get_details')!({ id: POST })
    expect(query.getCommentsWithReplies).toHaveBeenCalledWith(
      POST,
      teamAuth.principalId,
      permissions
    )
    const limited = new Set(['post.view_private'] as const)
    await collect({ ...teamAuth, permissions: limited }).get('get_details')!({ id: POST })
    expect(query.getCommentsWithReplies).toHaveBeenLastCalledWith(
      POST,
      teamAuth.principalId,
      limited
    )
    expect(result.isError, JSON.stringify(result.content)).not.toBe(true)
    const out = JSON.parse((result.content[0] as { text: string }).text)
    const file = (url: string, fileId: string) => ({
      fileId,
      url,
      contentType: 'image/png',
      size: 3,
      family: 'image',
    })
    expect(out.attachments).toEqual([file(`/api/files/post/${POST}/file_p`, 'file_p')])
    expect(out.comments[0].attachments).toEqual([
      file('/api/files/comment/post_comment_a/file_c', 'file_c'),
    ])
    expect(out.comments[0].replies[0].attachments).toEqual([
      file('/api/files/comment/post_comment_b/file_r', 'file_r'),
    ])
    expect(JSON.stringify(out)).not.toContain('secret')
    expect(JSON.stringify(out)).not.toContain('customer named this')
  })
})
