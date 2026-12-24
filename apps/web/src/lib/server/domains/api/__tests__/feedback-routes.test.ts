import { beforeEach, it, expect, vi } from 'vitest'
import { createId } from '@quackback/ids'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { NotFoundError } from '@/lib/shared/errors'
import { requestAs } from './route-fixture'
import { personalContext } from './personal-context'
import { Route as comment } from '@/routes/api/v1/comments/$commentId'
import { Route as react } from '@/routes/api/v1/comments/$commentId.reactions'
import { Route as proxy } from '@/routes/api/v1/posts/$postId.vote.proxy'
import { Route as posts } from '@/routes/api/v1/posts/index'
import { orderRoadmaps } from '../feedback-actions'
import { roadmapOrderBody } from '../feedback-contract'
import { changeSubscription } from '../post-review'

const calls = vi.hoisted(() => ({
  assertPostVotable: vi.fn(),
  assertPostViewable: vi.fn(),
  addVoteOnBehalf: vi.fn(),
  getCommentById: vi.fn(),
  addReaction: vi.fn(),
  assertNotBlocked: vi.fn(),
  updateSubscriptionLevel: vi.fn(),
  getSubscriptionStatus: vi.fn(),
  listRoadmaps: vi.fn(),
  reorderRoadmaps: vi.fn(),
  listInboxPosts: vi.fn(),
}))
vi.mock('@/lib/server/domains/posts/post.access', () => calls)
vi.mock('@/lib/server/domains/posts/post.voting', () => calls)
vi.mock('@/lib/server/domains/posts/post.inbox', () => calls)
vi.mock('@/lib/server/domains/comments/comment.query', () => calls)
vi.mock('@/lib/server/domains/comments/comment.reactions', () => calls)
vi.mock('@/lib/server/domains/principals/blocking', () => calls)
vi.mock('@/lib/server/domains/subscriptions/subscription.service', () => calls)
vi.mock('@/lib/server/domains/roadmaps/roadmap.service', () => calls)

const postId = createId('post'),
  commentId = createId('post_comment')
beforeEach(() => vi.resetAllMocks())
it('checks the selected post before recording a proxy vote', async () => {
  const auth = personalContext(['write:feedback'], P.POST_VOTE_ON_BEHALF)
  const voterPrincipalId = createId('principal')
  const vote = () =>
    requestAs(proxy, auth, {
      method: 'POST',
      params: { postId },
      path: 'posts/' + postId + '/vote/proxy',
      body: { voterPrincipalId },
    })
  calls.assertPostVotable.mockRejectedValueOnce(
    new NotFoundError('POST_NOT_FOUND', 'Post unavailable')
  )
  calls.addVoteOnBehalf.mockResolvedValue({ voted: false, voteCount: 1 })
  expect((await vote()).status).toBe(404)
  expect(calls.addVoteOnBehalf).not.toHaveBeenCalled()
  expect((await vote()).status).toBe(200)
  expect(calls.assertPostVotable).toHaveBeenCalledWith(
    postId,
    expect.objectContaining({ scopePrincipalId: auth.scopePrincipalId })
  )
  expect(calls.addVoteOnBehalf).toHaveBeenCalledOnce()
})
it('returns a private comment only with comment visibility', async () => {
  calls.getCommentById.mockResolvedValue({
    id: commentId,
    postId,
    isPrivate: true,
    content: 'Team only',
    createdAt: new Date(),
    attachments: [],
  })
  const read = (allowed: boolean) =>
    requestAs(
      comment,
      personalContext(
        ['read:feedback'],
        P.POST_VIEW_PRIVATE,
        ...(allowed ? [P.COMMENT_VIEW_PRIVATE] : [])
      ),
      { params: { commentId }, path: 'comments/' + commentId }
    )
  const denied = await read(false)
  expect(denied.status).toBe(404)
  expect(await denied.text()).not.toContain('Team only')
  const visible = await read(true)
  expect(visible.status).toBe(200)
  expect(await visible.json()).toMatchObject({
    data: { id: commentId, isPrivate: true, content: 'Team only' },
  })
})
it('changes reactions only with write access', async () => {
  const add = (write: boolean) =>
    requestAs(react, personalContext([write ? 'write:feedback' : 'read:feedback']), {
      method: 'POST',
      path: 'comments/' + commentId + '/reactions',
      params: { commentId },
      body: { action: 'add', emoji: '👍' },
    })
  calls.addReaction.mockResolvedValue({ added: true, reactions: [] })
  expect((await add(false)).status).toBe(403)
  expect(calls.addReaction).not.toHaveBeenCalled()
  expect((await add(true)).status).toBe(200)
  expect(calls.addReaction).toHaveBeenCalledOnce()
})
it('applies the change to the key owner after checking post visibility', async () => {
  const auth = personalContext(['write:account', 'read:feedback'])
  expect(auth.principalId).not.toBe(auth.scopePrincipalId)
  const change = () => changeSubscription(auth, postId, { level: 'all' })
  calls.assertPostViewable.mockRejectedValueOnce(
    new NotFoundError('POST_NOT_FOUND', 'Post unavailable')
  )
  await expect(change()).rejects.toMatchObject({ code: 'POST_NOT_FOUND' })
  expect(calls.updateSubscriptionLevel).not.toHaveBeenCalled()
  expect(calls.getSubscriptionStatus).not.toHaveBeenCalled()
  await change()
  expect(calls.updateSubscriptionLevel).toHaveBeenCalledExactlyOnceWith(
    auth.scopePrincipalId,
    postId,
    'all'
  )
  expect(calls.getSubscriptionStatus).toHaveBeenCalledExactlyOnceWith(auth.scopePrincipalId, postId)
})
it('accepts a permutation of the current roadmaps, including each one exactly once', async () => {
  const a = createId('roadmap'),
    b = createId('roadmap')
  calls.listRoadmaps.mockResolvedValue([{ id: a }, { id: b }])
  expect(roadmapOrderBody.safeParse({ roadmapIds: [a, a] }).success).toBe(false)
  for (const roadmapIds of [[a], [a, createId('roadmap')]]) {
    await expect(orderRoadmaps({ roadmapIds })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  }
  expect(calls.reorderRoadmaps).not.toHaveBeenCalled()
  await orderRoadmaps({ roadmapIds: [b, a] })
  expect(calls.reorderRoadmaps).toHaveBeenCalledExactlyOnceWith([b, a])
})
it('checks feedback sorting before fetching a page', async () => {
  const read = (sort: string) =>
    requestAs(posts, personalContext(['read:feedback'], P.POST_VIEW_PRIVATE), {
      path: 'posts?sort=' + sort,
    })
  calls.listInboxPosts.mockResolvedValue({ items: [], hasMore: false, nextCursor: null })
  expect((await read('unknown')).status).toBe(400)
  expect(calls.listInboxPosts).not.toHaveBeenCalled()
  for (const sort of ['votes', 'oldest', 'newest']) {
    expect((await read(sort)).status).toBe(200)
    expect(calls.listInboxPosts).toHaveBeenLastCalledWith(expect.objectContaining({ sort }))
  }
})
