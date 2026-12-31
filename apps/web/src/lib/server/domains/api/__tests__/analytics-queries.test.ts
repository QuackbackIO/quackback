import { beforeEach, describe, expect, it, vi } from 'vitest'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { copilot, dashboard, feedback, reportWindow, support, visitors } from '../analytics'
import { personalContext } from './personal-context'

const mocks = vi.hoisted(() => ({
  loadAnalyticsData: vi.fn(),
  getCopilotUsageMetrics: vi.fn(),
  supportReport: vi.fn(),
  visitorReport: vi.fn(),
}))
vi.mock('../../analytics/analytics-dashboard', () => mocks)
vi.mock('../../analytics/copilot-usage', () => mocks)
vi.mock('../../analytics/support-report', () => mocks)
vi.mock('../../analytics/visitor-report', () => mocks)

const query = (suffix = '') => new URL('https://reports.example.com/?' + suffix)
const { ANALYTICS_VIEW, POST_VIEW_PRIVATE, COMMENT_VIEW_PRIVATE, PEOPLE_VIEW, HELP_CENTER_MANAGE } =
  PERMISSIONS
const auth = personalContext(['read:feedback', 'read:chat'], ANALYTICS_VIEW)

describe('analytics read contracts', () => {
  beforeEach(() => vi.clearAllMocks())

  it('keeps aggregates separate from named people, private posts and support data', async () => {
    const topPosts = [{ title: 'Internal project' }]
    const topContributors = [{ name: 'Member' }]
    mocks.loadAnalyticsData.mockResolvedValue({
      summary: { posts: 4 },
      topPosts,
      topContributors,
      support: { conversations: 3 },
    })
    const limited = await feedback(auth, query())
    expect(limited).toMatchObject({
      summary: { posts: 4 },
      topPosts: [],
      topContributors: [],
      redacted: ['topPosts', 'topContributors'],
    })
    expect(limited).not.toHaveProperty('support')
    const editor = personalContext(
      ['read:feedback'],
      ANALYTICS_VIEW,
      POST_VIEW_PRIVATE,
      COMMENT_VIEW_PRIVATE
    )
    expect(await feedback(editor, query('period=7d'))).toMatchObject({
      topPosts,
      topContributors: [],
      redacted: ['topContributors'],
    })
    expect(mocks.loadAnalyticsData).toHaveBeenLastCalledWith('7d')
    const full = personalContext(
      ['read:feedback', 'read:chat'],
      ANALYTICS_VIEW,
      POST_VIEW_PRIVATE,
      COMMENT_VIEW_PRIVATE,
      PEOPLE_VIEW
    )
    expect(await dashboard(full, query())).toMatchObject({
      topPosts,
      topContributors,
      redacted: [],
      support: { conversations: 3 },
    })
  })

  it('includes Copilot citations only with both article scope and knowledge access', async () => {
    const topCitedSources = [{ name: 'Staff article' }]
    mocks.getCopilotUsageMetrics.mockResolvedValue({ topCitedSources, count: 3 })
    for (const role of [false, true]) {
      for (const grant of [false, true]) {
        const access = personalContext(
          grant ? ['read:feedback', 'read:chat', 'read:article'] : ['read:feedback', 'read:chat'],
          ANALYTICS_VIEW,
          ...(role ? [HELP_CENTER_MANAGE] : [])
        )
        const visible = grant && role
        expect(await copilot(access, query())).toEqual({
          count: 3,
          topCitedSources: visible ? topCitedSources : [],
          redacted: visible ? [] : ['topCitedSources'],
        })
      }
    }
  })

  it('keeps explicit UTC offsets and accepts up to 366 days', () => {
    const from = '2024-01-01T00:00:00-04:00'
    const to = '2025-01-01T04:00:00Z'
    expect(reportWindow({ from, to })).toEqual([new Date('2024-01-01T04:00:00Z'), new Date(to)])
    expect(reportWindow({}, new Date('2024-03-01T00:00:00Z'))[0]).toEqual(
      new Date('2024-01-31T00:00:00Z')
    )
    for (const window of [
      { from },
      { to },
      { from, to, period: '7d' as const },
      { from: to, to: from },
      { from, to: from },
      { from, to: '2025-01-01T04:00:00.001Z' },
    ]) {
      expect(() => reportWindow(window)).toThrow(
        expect.objectContaining({ code: 'VALIDATION_ERROR' })
      )
    }
  })
  it('rejects duplicate report filters instead of choosing the last value', async () => {
    for (const read of [
      () => dashboard(auth, query('period=7d&period=12m')),
      () => visitors(query('surface=portal&surface=widget')),
      () => support(query('period=7d&period=90d')),
    ]) {
      await expect(async () => read()).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    }
    expect(mocks.loadAnalyticsData).not.toHaveBeenCalled()
    expect(mocks.visitorReport).not.toHaveBeenCalled()
    expect(mocks.supportReport).not.toHaveBeenCalled()
  })
})
