// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
  useRouter: () => undefined,
}))

import { HelpCenterPopularArticles } from '../help-center-popular-articles'

afterEach(cleanup)

const article = {
  id: 'kb_article_1',
  urlId: 1,
  slug: 'about-goodspeed-computer',
  title: 'เกี่ยวกับ Goodspeed Computer',
  categorySlug: 'goodspeed-support-guides',
  categoryName: 'คู่มือการใช้งานและข้อมูลบริการ',
}

it('uses the configured locale in popular article links instead of hardcoding en', () => {
  render(
    <IntlProvider locale="th">
      <HelpCenterPopularArticles articles={[article]} locale="th" />
    </IntlProvider>
  )
  expect(screen.getByRole('link')).toHaveAttribute(
    'href',
    '/hc/th/articles/1-about-goodspeed-computer'
  )
})

it('falls back to the default en locale when locale is omitted', () => {
  render(
    <IntlProvider locale="en">
      <HelpCenterPopularArticles articles={[article]} />
    </IntlProvider>
  )
  expect(screen.getByRole('link')).toHaveAttribute(
    'href',
    '/hc/en/articles/1-about-goodspeed-computer'
  )
})
