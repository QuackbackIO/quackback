/**
 * statusEmailFollowerSummaryFn, the Change status dialog's one read for
 * "Notify N followers": it needs post.set_status, counts for the caller as
 * the actor, and refuses more posts than a selection can sensibly hold.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError } from '@/lib/shared/errors'

vi.mock('@tanstack/react-start', () => ({
  createServerOnlyFn: <T>(fn: T) => fn,
  createServerFn: () => {
    let schema: { parse: (v: unknown) => unknown } | null = null
    let handler: ((args: { data: unknown }) => Promise<unknown>) | null = null
    const fn = async (args?: { data?: unknown }) => {
      if (!handler) throw new Error('handler not registered')
      return handler({ data: schema ? schema.parse(args?.data) : args?.data })
    }
    fn.validator = (s: { parse: (v: unknown) => unknown }) => {
      schema = s
      return fn
    }
    fn.handler = (h: (args: { data: unknown }) => Promise<unknown>) => {
      handler = h
      return fn
    }
    return fn
  },
}))

const requireAuth = vi.fn()
vi.mock('@/lib/server/functions/auth-helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/auth-helpers')>()),
  requireAuth: (...args: unknown[]) => requireAuth(...args),
}))

const summary = vi.fn()
vi.mock('@/lib/server/events/targets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/events/targets')>()),
  statusEmailFollowerSummary: (...args: unknown[]) => summary(...args),
}))

const { statusEmailFollowerSummaryFn, STATUS_SUMMARY_MAX_POSTS } = await import('../posts')

beforeEach(() => {
  vi.clearAllMocks()
  requireAuth.mockResolvedValue({ principal: { id: 'principal_tess' } })
  summary.mockResolvedValue({ people: 3, emails: 4 })
})

describe('statusEmailFollowerSummaryFn', () => {
  it('needs post.set_status and counts for the caller', async () => {
    const result = await statusEmailFollowerSummaryFn({ data: { postIds: ['post_a', 'post_b'] } })

    expect(result).toEqual({ people: 3, emails: 4 })
    expect(requireAuth).toHaveBeenCalledWith({ permission: PERMISSIONS.POST_SET_STATUS })
    expect(summary).toHaveBeenCalledWith(['post_a', 'post_b'], 'principal_tess')
  })

  it('asks nothing when the caller may not set a status', async () => {
    requireAuth.mockRejectedValue(new Error('Forbidden'))
    await expect(statusEmailFollowerSummaryFn({ data: { postIds: ['post_a'] } })).rejects.toThrow(
      'Forbidden'
    )
    expect(summary).not.toHaveBeenCalled()
  })

  it('refuses more posts than the cap with a typed error', async () => {
    const postIds = Array.from({ length: STATUS_SUMMARY_MAX_POSTS + 1 }, (_, i) => `post_${i}`)
    const err = await statusEmailFollowerSummaryFn({ data: { postIds } }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(ValidationError)
    expect((err as ValidationError).code).toBe('TOO_MANY_POSTS')
    expect(summary).not.toHaveBeenCalled()
  })

  it('counts a repeated post once', async () => {
    await statusEmailFollowerSummaryFn({ data: { postIds: ['post_a', 'post_a'] } })
    expect(summary).toHaveBeenCalledWith(['post_a'], 'principal_tess')
  })
})
