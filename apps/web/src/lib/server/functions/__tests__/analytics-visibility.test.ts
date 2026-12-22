import { expect, it, vi } from 'vitest'
import { PERMISSIONS as P } from '@/lib/shared/permissions'
import { getAnalyticsData } from '../analytics'

const requireAuth = vi.hoisted(() => vi.fn())
vi.mock('../auth-helpers', () => ({ requireAuth }))
vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => ({ validator: () => ({ handler: (fn: unknown) => fn }) }),
}))

const report = {
  totalPosts: 2,
  topPosts: [{ title: 'Private' }],
  topContributors: [{ name: 'Example' }],
}
vi.mock('@/lib/server/domains/analytics/analytics-dashboard', () => ({
  loadAnalyticsData: async () => report,
}))

it('uses the current teammate permissions for each analytics response', async () => {
  const request = () => getAnalyticsData({ data: { period: '7d' } })
  requireAuth.mockResolvedValueOnce({ permissions: [P.ANALYTICS_VIEW, P.PEOPLE_VIEW] })
  expect(await request()).toMatchObject({
    totalPosts: 2,
    topPosts: [],
    topContributors: [],
    redacted: ['topPosts', 'topContributors'],
  })
  expect(requireAuth).toHaveBeenCalledWith({ permission: P.ANALYTICS_VIEW })
  const privateActivity = [P.ANALYTICS_VIEW, P.COMMENT_VIEW_PRIVATE, P.POST_VIEW_PRIVATE]
  requireAuth.mockResolvedValueOnce({ permissions: privateActivity })
  expect(await request()).toMatchObject({
    topPosts: report.topPosts,
    topContributors: [],
    redacted: ['topContributors'],
  })
  requireAuth.mockResolvedValueOnce({ permissions: [...privateActivity, P.PEOPLE_VIEW] })
  expect(await request()).toMatchObject({ ...report, redacted: [] })
  requireAuth.mockResolvedValueOnce({})
  expect(await request()).toMatchObject({ topPosts: [], topContributors: [] })
})
