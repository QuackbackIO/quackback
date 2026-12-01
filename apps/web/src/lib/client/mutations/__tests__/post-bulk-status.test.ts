/**
 * Coverage for bulkChangePostStatuses (feedback inbox bulk status change): the
 * whole selection goes to the server in ONE request (bulkChangePostStatusFn),
 * which changes each post down the single-post path and reports each refused
 * post with a reason. These tests pin the one request, what it carries, and
 * the summary shape the dialog reports from.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { PostId, PostStatusId } from '@quackback/ids'

const hoisted = vi.hoisted(() => ({
  changePostStatusFn: vi.fn(),
  bulkChangePostStatusFn: vi.fn(),
}))

vi.mock('@/lib/server/functions/posts', () => ({
  changePostStatusFn: hoisted.changePostStatusFn,
  changePostBoardFn: vi.fn(),
  updatePostFn: vi.fn(),
  setPostOwnerFn: vi.fn(),
  setPostEtaFn: vi.fn(),
  updatePostTagsFn: vi.fn(),
  createPostFn: vi.fn(),
  toggleCommentsLockFn: vi.fn(),
  deletePostFn: vi.fn(),
  restorePostFn: vi.fn(),
  proxyVoteFn: vi.fn(),
  removeVoteFn: vi.fn(),
}))

vi.mock('@/lib/server/functions/post-status-bulk', () => ({
  bulkChangePostStatusFn: hoisted.bulkChangePostStatusFn,
}))

vi.mock('@/lib/server/functions/public-posts', () => ({
  toggleVoteFn: vi.fn(),
}))

import { bulkChangePostStatuses } from '../post-bulk-status'

const STATUS = 'post_status_planned' as PostStatusId
const IDS = ['post_p1', 'post_p2', 'post_p3'] as PostId[]

beforeEach(() => {
  vi.clearAllMocks()
  hoisted.bulkChangePostStatusFn.mockImplementation(
    async ({ data }: { data: { postIds: string[] } }) => ({
      succeeded: data.postIds,
      failed: [],
    })
  )
})

describe('bulkChangePostStatuses', () => {
  it('sends the whole selection in one request, never one request per post', async () => {
    const result = await bulkChangePostStatuses(IDS, STATUS)
    expect(result).toEqual({ succeeded: IDS, failed: [] })
    expect(hoisted.bulkChangePostStatusFn).toHaveBeenCalledTimes(1)
    expect(hoisted.bulkChangePostStatusFn).toHaveBeenCalledWith({
      data: { postIds: IDS, statusId: STATUS },
    })
    expect(hoisted.changePostStatusFn).not.toHaveBeenCalled()
  })

  it('carries the trimmed comment and the notify choice', async () => {
    await bulkChangePostStatuses(IDS, STATUS, {
      comment: '  Shipped  ',
      notifySubscribers: false,
    })
    expect(hoisted.bulkChangePostStatusFn).toHaveBeenCalledWith({
      data: { postIds: IDS, statusId: STATUS, comment: 'Shipped', notifySubscribers: false },
    })
  })

  it('reports the posts the server refused, with its reasons', async () => {
    hoisted.bulkChangePostStatusFn.mockResolvedValueOnce({
      succeeded: ['post_p1', 'post_p3'],
      failed: [{ id: 'post_p2', reason: 'Post post_p2 not found' }],
    })
    const result = await bulkChangePostStatuses(IDS, STATUS)
    expect(result).toEqual({
      succeeded: ['post_p1', 'post_p3'],
      failed: [{ id: 'post_p2', reason: 'Post post_p2 not found' }],
    })
  })

  it('a refused request rejects as a whole (the dialog marks every post not changed)', async () => {
    hoisted.bulkChangePostStatusFn.mockRejectedValueOnce(new Error('Status not found'))
    await expect(bulkChangePostStatuses(IDS, STATUS)).rejects.toThrow('Status not found')
  })

  it('refuses more posts than one change covers, sending nothing', async () => {
    const { STATUS_CHANGE_MAX_POSTS } = await import('@/lib/shared/status-change-limit')
    const ids = Array.from({ length: STATUS_CHANGE_MAX_POSTS + 1 }, (_, i) => `post_${i}` as PostId)
    await expect(bulkChangePostStatuses(ids, STATUS)).rejects.toMatchObject({
      code: 'TOO_MANY_POSTS',
    })
    expect(hoisted.bulkChangePostStatusFn).not.toHaveBeenCalled()
  })
})
