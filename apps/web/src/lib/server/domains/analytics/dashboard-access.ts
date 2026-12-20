import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { loadAnalyticsData } from './analytics-dashboard'

// Aggregates are the analytics grant. Ranked rows also expose titles,
// individual comment counts and named contributors. Scope those separately.
export async function dashboardForViewer(
  period: Parameters<typeof loadAnalyticsData>[0],
  permissions: Iterable<PermissionKey>
) {
  const data = await loadAnalyticsData(period)
  const held = new Set(permissions)
  const activity =
    held.has(PERMISSIONS.POST_VIEW_PRIVATE) && held.has(PERMISSIONS.COMMENT_VIEW_PRIVATE)
  const people = activity && held.has(PERMISSIONS.PEOPLE_VIEW)
  return {
    ...data,
    topPosts: activity ? data.topPosts : [],
    topContributors: people ? data.topContributors : [],
    redacted: [...(!activity ? ['topPosts'] : []), ...(!people ? ['topContributors'] : [])],
  }
}
