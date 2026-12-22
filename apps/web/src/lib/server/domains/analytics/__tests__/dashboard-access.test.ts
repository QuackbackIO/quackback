import { expect, it, vi } from 'vitest'
import { PERMISSIONS as p, type PermissionKey } from '@/lib/shared/permissions'
import { dashboardForViewer } from '../dashboard-access'

const data = vi.hoisted(() => ({
  totalPosts: 3,
  topPosts: [{ title: 'Ranked', comments: 2 }],
  topContributors: [{ name: 'Alex' }],
}))

vi.mock('../analytics-dashboard', () => ({ loadAnalyticsData: vi.fn(async () => data) }))

it('preserves aggregates but gates ranked posts and named contributors separately', async () => {
  const activity = [p.POST_VIEW_PRIVATE, p.COMMENT_VIEW_PRIVATE]
  for (const missing of activity) {
    const held = new Set<PermissionKey>([p.ANALYTICS_VIEW, p.PEOPLE_VIEW, ...activity])
    held.delete(missing)
    expect(await dashboardForViewer('7d', held.values())).toEqual({
      totalPosts: 3,
      topPosts: [],
      topContributors: [],
      redacted: ['topPosts', 'topContributors'],
    })
  }
  expect(await dashboardForViewer('7d', [p.ANALYTICS_VIEW, ...activity])).toEqual({
    ...data,
    topContributors: [],
    redacted: ['topContributors'],
  })
  expect(await dashboardForViewer('7d', [p.ANALYTICS_VIEW, ...activity, p.PEOPLE_VIEW])).toEqual({
    ...data,
    redacted: [],
  })
})
