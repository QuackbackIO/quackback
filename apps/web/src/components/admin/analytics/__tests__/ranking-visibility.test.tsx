// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'
import { AnalyticsTopPosts } from '../analytics-top-posts'
import { AnalyticsTopContributors } from '../analytics-top-contributors'

afterEach(cleanup)

it.each([true, false])(
  'distinguishes a restricted ranking from an empty period (posts hidden: %s)',
  (hidden) => {
    renderInEnglish(
      <>
        <AnalyticsTopPosts posts={[]} redacted={hidden} />
        <AnalyticsTopContributors contributors={[]} redacted={!hidden} />
      </>
    )
    expect(screen.getAllByText('You don’t have permission to view this list.')).toHaveLength(1)
    expect(!!screen.queryByText('No posts in this period')).toBe(!hidden)
    expect(!!screen.queryByText('No contributor activity in this period')).toBe(hidden)
  }
)
