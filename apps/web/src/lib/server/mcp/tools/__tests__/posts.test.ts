import { describe, expect, it, vi, beforeEach } from 'vitest'
import { checkedAgainstOutputSchema } from './output-schema-check'
import type { CallToolResult } from '@modelcontextprotocol/server'

const mockUpdatePost = vi.fn()
const mockCreatePost = vi.fn()
const mockAssertValid = vi.fn(async () => undefined)
vi.mock('@/lib/server/domains/posts/post.service', () => ({
  createPost: (...args: unknown[]) => mockCreatePost(...args),
  updatePost: (...args: unknown[]) => mockUpdatePost(...args),
  assertPostUpdateValid: (...args: unknown[]) => mockAssertValid(...(args as [])),
}))
const mockChangeStatus = vi.fn()
vi.mock('@/lib/server/domains/posts/post.status', () => ({
  changeStatus: (...args: unknown[]) => mockChangeStatus(...args),
}))
const mockChangeStatuses = vi.fn()
vi.mock('@/lib/server/domains/posts/post.status-bulk', () => ({
  changeStatuses: (...args: unknown[]) => mockChangeStatuses(...args),
}))
vi.mock('@/lib/server/domains/posts/post.voting', () => ({
  voteOnPost: vi.fn(),
  addVoteOnBehalf: vi.fn(),
  removeVote: vi.fn(),
  blockedVoteToggle: vi.fn(async () => null),
}))
// No one here is blocked; blocked-person-tools.db.test.ts drives the guard.
vi.mock('@/lib/server/domains/principals/blocking', () => ({
  assertNotBlocked: vi.fn(async () => undefined),
}))
vi.mock('@/lib/server/domains/posts/post.merge', () => ({
  mergePost: vi.fn(),
  unmergePost: vi.fn(),
}))
vi.mock('@/lib/server/domains/posts/post.user-actions', () => ({
  softDeletePost: vi.fn(),
  restorePost: vi.fn(),
}))
vi.mock('@/lib/server/domains/activity/activity.service', () => ({
  getActivityForPost: vi.fn(),
  createActivity: vi.fn(),
}))
vi.mock('@/lib/server/domains/segments/segment-membership.service', () => ({
  segmentIdsForPrincipal: async () => new Set(),
}))

const subs = vi.hoisted(() => ({
  listPostSubscribers: vi.fn(),
  addPostSubscriber: vi.fn(),
  removePostSubscriber: vi.fn(),
  followPost: vi.fn(),
  unfollowPost: vi.fn(),
}))
vi.mock('@/lib/server/domains/posts/post.subscribers', () => subs)

import { registerPostTools, resolveOwnerPrincipalId } from '../posts'
import type { McpAuthContext } from '../../types'

type Handler = (args: Record<string, unknown>) => Promise<CallToolResult>

function collect(auth: McpAuthContext): Map<string, Handler> {
  const handlers = new Map<string, Handler>()
  const fakeServer = {
    registerTool: (name: string, config: unknown, handler: Handler) => {
      handlers.set(name, checkedAgainstOutputSchema(config, handler))
    },
  }
  registerPostTools(fakeServer as never, auth)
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

beforeEach(() => vi.clearAllMocks())

describe('resolveOwnerPrincipalId', () => {
  it('maps "me" to the authenticated teammate and leaves TypeIDs and null alone', () => {
    expect(resolveOwnerPrincipalId('me', 'principal_james' as never)).toBe('principal_james')
    expect(resolveOwnerPrincipalId('principal_other' as never, 'principal_james' as never)).toBe(
      'principal_other'
    )
    expect(resolveOwnerPrincipalId(null, 'principal_james' as never)).toBeNull()
    expect(resolveOwnerPrincipalId(undefined, 'principal_james' as never)).toBeUndefined()
  })
})

describe('triage_post MCP tool', () => {
  it('assigns the authenticated teammate when ownerPrincipalId is "me"', async () => {
    mockUpdatePost.mockResolvedValue({
      id: 'post_1',
      title: 'Dark mode',
      statusId: 'post_status_1',
      ownerPrincipalId: 'principal_james',
      updatedAt: '2026-09-07T00:00:00.000Z',
    })
    await collect(teamAuth).get('triage_post')!({
      postId: 'post_1',
      ownerPrincipalId: 'me',
    })
    expect(mockUpdatePost).toHaveBeenCalledWith(
      'post_1',
      expect.objectContaining({ ownerPrincipalId: 'principal_james' }),
      expect.objectContaining({ principalId: 'principal_james' }),
      { notifySubscribers: undefined }
    )
  })

  const changed = {
    id: 'post_1',
    title: 'Dark mode',
    statusId: 'post_status_2',
    ownerPrincipalId: null,
    updatedAt: '2026-09-07T00:00:00.000Z',
  }

  it('changes the status with a comment posted as the teammate', async () => {
    mockChangeStatus.mockResolvedValue(changed)
    const result = await collect(teamAuth).get('triage_post')!({
      postId: 'post_1',
      statusId: 'post_status_2',
      comment: 'Shipping soon',
      notifySubscribers: false,
    })
    expect(result.isError).toBeFalsy()
    expect(mockChangeStatus).toHaveBeenCalledWith(
      'post_1',
      'post_status_2',
      expect.objectContaining({ principalId: 'principal_james' }),
      expect.objectContaining({
        notifySubscribers: false,
        comment: expect.objectContaining({
          content: 'Shipping soon',
          author: expect.objectContaining({ principalId: 'principal_james', role: 'admin' }),
          actor: expect.objectContaining({ principalId: 'principal_james' }),
        }),
      })
    )
    expect(mockUpdatePost).not.toHaveBeenCalled()
  })

  it('passes notifySubscribers false on a plain status change', async () => {
    mockUpdatePost.mockResolvedValue(changed)
    await collect(teamAuth).get('triage_post')!({
      postId: 'post_1',
      statusId: 'post_status_2',
      notifySubscribers: false,
    })
    expect(mockUpdatePost).toHaveBeenCalledWith(
      'post_1',
      expect.objectContaining({ statusId: 'post_status_2' }),
      expect.anything(),
      { notifySubscribers: false }
    )
    expect(mockChangeStatus).not.toHaveBeenCalled()
  })

  it('refuses a status change with a comment when the owner is invalid, before writing anything', async () => {
    const { ValidationError } = await import('@/lib/shared/errors')
    mockAssertValid.mockRejectedValueOnce(
      new ValidationError('INVALID_OWNER', 'A post owner must be a teammate')
    )
    const result = await collect(teamAuth).get('triage_post')!({
      postId: 'post_1',
      statusId: 'post_status_2',
      comment: 'Shipping soon',
      ownerPrincipalId: 'principal_customer',
    })
    expect(result.isError).toBe(true)
    expect(mockChangeStatus).not.toHaveBeenCalled()
    expect(mockUpdatePost).not.toHaveBeenCalled()
  })

  it('refuses a comment without a status change', async () => {
    const result = await collect(teamAuth).get('triage_post')!({
      postId: 'post_1',
      comment: 'Hello',
    })
    expect(result.isError).toBe(true)
    expect(mockUpdatePost).not.toHaveBeenCalled()
    expect(mockChangeStatus).not.toHaveBeenCalled()
  })
})

describe('post subscriber MCP tools', () => {
  const readAuth = { ...teamAuth, scopes: ['read:feedback'] } as unknown as McpAuthContext
  const parse = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text)

  it('list_post_subscribers returns who follows, why and how, marking customer names', async () => {
    subs.listPostSubscribers.mockResolvedValue([
      {
        principalId: 'principal_ada',
        displayName: 'Ada',
        email: 'ada@example.com',
        avatarUrl: null,
        isTeamMember: false,
        reason: 'added',
        level: 'status_only',
        canView: true,
        createdAt: new Date('2026-10-01T00:00:00.000Z'),
      },
    ])
    const out = await collect(readAuth).get('list_post_subscribers')!({ postId: 'post_1' })
    const body = parse(out)
    expect(body.subscribers).toEqual([
      {
        principalId: 'principal_ada',
        displayName: 'Ada',
        email: 'ada@example.com',
        isTeamMember: false,
        reason: 'added',
        level: 'status_only',
        canView: true,
      },
    ])
    expect(JSON.stringify(body.untrusted)).toContain('subscribers[0].displayName')
  })

  it('subscribe_post subscribes and unsubscribes someone else as the caller', async () => {
    subs.addPostSubscriber.mockResolvedValue({ added: true })
    subs.removePostSubscriber.mockResolvedValue({ removed: true })
    const handlers = collect(teamAuth)
    const added = parse(
      await handlers.get('subscribe_post')!({
        postId: 'post_1',
        principalId: 'principal_ada',
        action: 'add',
        level: 'status_only',
      })
    )
    expect(added).toMatchObject({ principalId: 'principal_ada', subscribed: true, changed: true })
    expect(subs.addPostSubscriber).toHaveBeenCalledWith(
      'post_1',
      'principal_ada',
      expect.objectContaining({ principalId: 'principal_james' }),
      { level: 'status_only' }
    )
    await handlers.get('subscribe_post')!({
      postId: 'post_1',
      principalId: 'principal_ada',
      action: 'remove',
    })
    expect(subs.removePostSubscriber).toHaveBeenCalledWith(
      'post_1',
      'principal_ada',
      expect.anything()
    )
    expect(subs.followPost).not.toHaveBeenCalled()
  })

  it('subscribe_post without a principal follows or unfollows the post for the caller', async () => {
    subs.followPost.mockResolvedValue({ added: false })
    subs.unfollowPost.mockResolvedValue({ removed: true })
    const handlers = collect(teamAuth)
    expect(
      parse(await handlers.get('subscribe_post')!({ postId: 'post_1', action: 'add' }))
    ).toMatchObject({ principalId: 'principal_james', subscribed: true, changed: false })
    await handlers.get('subscribe_post')!({ postId: 'post_1', action: 'remove' })
    expect(subs.unfollowPost).toHaveBeenCalledWith(
      'post_1',
      expect.objectContaining({ principalId: 'principal_james' })
    )
    expect(subs.addPostSubscriber).not.toHaveBeenCalled()
  })

  it('refuses a self follow from an API key, which has no subscription of its own', async () => {
    const keyAuth = { ...teamAuth, userId: undefined } as unknown as McpAuthContext
    const out = await collect(keyAuth).get('subscribe_post')!({ postId: 'post_1', action: 'add' })
    expect(out.isError).toBe(true)
    expect((out.content[0] as { text: string }).text).toContain('PERSON_REQUIRED')
    expect(subs.followPost).not.toHaveBeenCalled()
  })
})

describe('set_posts_status MCP tool', () => {
  it('changes many posts in one call, with the comment posted as the teammate', async () => {
    mockChangeStatuses.mockResolvedValue({
      succeeded: ['post_1', 'post_3'],
      failed: [{ id: 'post_2', code: 'POST_NOT_FOUND', reason: 'Post post_2 not found' }],
    })
    const result = await collect(teamAuth).get('set_posts_status')!({
      postIds: ['post_1', 'post_2', 'post_3'],
      statusId: 'post_status_2',
      comment: 'Shipped',
      notifySubscribers: false,
    })
    expect(result.isError).toBeFalsy()
    expect(mockChangeStatuses).toHaveBeenCalledTimes(1)
    expect(mockChangeStatuses).toHaveBeenCalledWith(
      ['post_1', 'post_2', 'post_3'],
      'post_status_2',
      expect.objectContaining({ principalId: 'principal_james' }),
      expect.objectContaining({
        notifySubscribers: false,
        policyActor: expect.objectContaining({ principalId: 'principal_james', role: 'admin' }),
        comment: expect.objectContaining({
          content: 'Shipped',
          author: expect.objectContaining({ principalId: 'principal_james', role: 'admin' }),
        }),
      })
    )
    const body = JSON.parse((result.content[0] as { text: string }).text)
    expect(body).toEqual({
      succeeded: ['post_1', 'post_3'],
      failed: [{ postId: 'post_2', code: 'POST_NOT_FOUND', reason: 'Post post_2 not found' }],
    })
  })

  it('without a comment sends none', async () => {
    mockChangeStatuses.mockResolvedValue({ succeeded: ['post_1'], failed: [] })
    await collect(teamAuth).get('set_posts_status')!({
      postIds: ['post_1'],
      statusId: 'post_status_2',
    })
    expect(mockChangeStatuses.mock.calls[0]![3]).toMatchObject({ comment: undefined })
  })
})

describe('create_post MCP tool', () => {
  const portalAuth = {
    ...teamAuth,
    principalId: 'principal_carl',
    name: 'Carl',
    email: 'carl@example.com',
    role: 'user' as const,
  } as unknown as McpAuthContext
  const args = {
    boardId: 'board_1',
    title: 'Dark mode',
    statusId: 'post_status_complete',
    tagIds: ['post_tag_internal'],
  }

  beforeEach(() => {
    mockCreatePost.mockResolvedValue({
      id: 'post_1',
      title: 'Dark mode',
      boardId: 'board_1',
      statusId: 'post_status_open',
      createdAt: '2026-11-20T00:00:00.000Z',
    })
  })

  it("drops a portal user's status and tags, so the post takes the board default and no tags", async () => {
    const result = await collect(portalAuth).get('create_post')!(args)
    expect(result.isError).not.toBe(true)
    const [input] = mockCreatePost.mock.calls[0]
    expect(input).toMatchObject({ boardId: 'board_1', title: 'Dark mode' })
    expect(input.statusId).toBeUndefined()
    expect(input.tagIds).toBeUndefined()
  })

  it('passes fileIds through as the files the post carries, attached by the caller', async () => {
    await collect(teamAuth).get('create_post')!({ ...args, fileIds: ['file_1', 'file_2'] })
    const [input, , options] = mockCreatePost.mock.calls[0]
    expect(input.attachments).toEqual([{ fileId: 'file_1' }, { fileId: 'file_2' }])
    // A teammate may attach any staged file; the sender is the caller.
    expect(options.attachmentSender).toEqual({
      principalId: 'principal_james',
      canAttachAnyFile: true,
    })
  })

  it('a portal user attaches only their own uploads, and no fileIds means no attachments', async () => {
    await collect(portalAuth).get('create_post')!({ ...args, fileIds: ['file_1'] })
    expect(mockCreatePost.mock.calls[0][2].attachmentSender).toEqual({
      principalId: 'principal_carl',
      canAttachAnyFile: false,
    })
    await collect(portalAuth).get('create_post')!(args)
    expect(mockCreatePost.mock.calls[1][0].attachments).toBeUndefined()
  })

  it("passes a teammate's status and tags through", async () => {
    const result = await collect(teamAuth).get('create_post')!(args)
    expect(result.isError).not.toBe(true)
    expect(mockCreatePost.mock.calls[0][0]).toMatchObject({
      statusId: 'post_status_complete',
      tagIds: ['post_tag_internal'],
    })
  })
})
