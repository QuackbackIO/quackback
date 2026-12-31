/**
 * The post language jobs are queued only when post translation is on and the
 * workspace can make translations; a failure to queue never fails the write.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PostId } from '@quackback/ids'

const enqueueJob = vi.fn()
const getLanguageConfig = vi.fn()
const translationsCanBeMade = vi.fn()

vi.mock('@/lib/server/jobs/job-queue', () => ({ enqueueJob }))
vi.mock('@/lib/server/domains/settings/settings.service', () => ({ getLanguageConfig }))
vi.mock('../post-translation.limits', () => ({ translationsCanBeMade }))

const {
  POST_LANGUAGE_BACKFILL_QUEUE,
  POST_LANGUAGE_NAME_QUEUE,
  queuePostLanguageBackfill,
  queuePostLanguageNaming,
} = await import('../post-language.queue')

const postId = 'post_01' as PostId

beforeEach(() => {
  vi.clearAllMocks()
  getLanguageConfig.mockResolvedValue({ translatePosts: true })
  translationsCanBeMade.mockResolvedValue(true)
  enqueueJob.mockResolvedValue(undefined)
})

describe.each([
  ['the backfill after an import', () => queuePostLanguageBackfill(), POST_LANGUAGE_BACKFILL_QUEUE],
  ['naming one post', () => queuePostLanguageNaming(postId), POST_LANGUAGE_NAME_QUEUE],
])('%s', (_, queue, queueName) => {
  it('is queued when post translation is on and translations can be made', async () => {
    await queue()
    expect(enqueueJob).toHaveBeenCalledWith(expect.objectContaining({ queue: queueName }))
  })

  it('is not queued when post translation is off', async () => {
    getLanguageConfig.mockResolvedValue({ translatePosts: false })
    await queue()
    expect(enqueueJob).not.toHaveBeenCalled()
  })

  it('is not queued when the workspace cannot make translations', async () => {
    translationsCanBeMade.mockResolvedValue(false)
    await queue()
    expect(enqueueJob).not.toHaveBeenCalled()
  })

  it('never throws when queueing fails', async () => {
    enqueueJob.mockRejectedValue(new Error('queue down'))
    await expect(queue()).resolves.toBeUndefined()
  })
})
