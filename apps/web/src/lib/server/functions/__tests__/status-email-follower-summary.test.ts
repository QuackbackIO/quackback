/**
 * statusEmailFollowerSummaryFn, the Change status dialog's one read for
 * "Notify N followers": it needs post.set_status, counts for the caller as
 * the actor, and refuses more posts than a selection can sensibly hold.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { createId } from '@quackback/ids'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { STATUS_CHANGE_MAX_POSTS } from '@/lib/shared/status-change-limit'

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

const { statusEmailFollowerSummaryFn } = await import('../posts')

const A = createId('post')
const B = createId('post')

beforeEach(() => {
  vi.clearAllMocks()
  requireAuth.mockResolvedValue({ principal: { id: 'principal_tess' } })
  summary.mockResolvedValue({ people: 3, emails: 4 })
})

describe('statusEmailFollowerSummaryFn', () => {
  it('needs post.set_status and counts for the caller', async () => {
    const result = await statusEmailFollowerSummaryFn({ data: { postIds: [A, B] } })

    expect(result).toEqual({ people: 3, emails: 4 })
    expect(requireAuth).toHaveBeenCalledWith({ permission: PERMISSIONS.POST_SET_STATUS })
    expect(summary).toHaveBeenCalledWith([A, B], 'principal_tess')
  })

  it('asks nothing when the caller may not set a status', async () => {
    requireAuth.mockRejectedValue(new Error('Forbidden'))
    await expect(statusEmailFollowerSummaryFn({ data: { postIds: [A] } })).rejects.toThrow(
      'Forbidden'
    )
    expect(summary).not.toHaveBeenCalled()
  })

  it('refuses more posts than the cap as invalid input, asking nothing', async () => {
    const postIds = Array.from({ length: STATUS_CHANGE_MAX_POSTS + 1 }, () => A)
    const err = await statusEmailFollowerSummaryFn({ data: { postIds } }).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(z.ZodError)
    expect(requireAuth).not.toHaveBeenCalled()
    expect(summary).not.toHaveBeenCalled()
  })

  it('refuses an id that is not a post TypeID as invalid input', async () => {
    for (const bad of ['post_a', createId('board'), "'; drop table"]) {
      const err = await statusEmailFollowerSummaryFn({ data: { postIds: [bad] } }).catch(
        (e: unknown) => e
      )
      expect(err, bad).toBeInstanceOf(z.ZodError)
    }
    expect(summary).not.toHaveBeenCalled()
  })

  it('counts a repeated post once', async () => {
    await statusEmailFollowerSummaryFn({ data: { postIds: [A, A] } })
    expect(summary).toHaveBeenCalledWith([A], 'principal_tess')
  })
})
