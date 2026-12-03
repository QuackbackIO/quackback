// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import de from '@/locales/de.json'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: React.ReactNode }) => (
    <a href={to}>{children}</a>
  ),
  useRouter: () => undefined,
}))

import { HelpCenterCategoryGrid, contentBodyProps } from '../help-center-category-grid'

afterEach(cleanup)

const category = (articleCount: number) => ({
  id: 'kb_category_1',
  urlId: 1,
  slug: 'general',
  name: 'General',
  icon: null,
  description: null,
  articleCount,
})

it('speaks the visitor language when the help center has nothing to show', () => {
  render(
    <IntlProvider locale="de" messages={de}>
      <HelpCenterCategoryGrid categories={[]} />
    </IntlProvider>
  )
  expect(screen.getByText(de['portal.hc.categoryGrid.empty'])).toBeInTheDocument()
})

it('counts articles with the plural rules of the language', () => {
  render(
    <IntlProvider locale="en">
      <HelpCenterCategoryGrid categories={[category(1), { ...category(3), id: 'kb_category_2' }]} />
    </IntlProvider>
  )
  expect(screen.getByText('1 article')).toBeInTheDocument()
  expect(screen.getByText('3 articles')).toBeInTheDocument()
})

it('marks main-language collections with their language on the home in another visitor language', () => {
  render(
    <IntlProvider locale="ar" messages={{}} onError={() => {}}>
      <HelpCenterCategoryGrid categories={[{ ...category(1), description: 'Getting started.' }]} />
    </IntlProvider>
  )
  const name = screen.getByRole('heading', { name: 'General' })
  expect(name).toHaveAttribute('lang', 'en')
  // Read in its own order, aligned with the page: no fixed direction.
  expect(name).not.toHaveAttribute('dir')
  expect(name).toHaveClass('written')
  const description = screen.getByText('Getting started.')
  expect(description).toHaveAttribute('lang', 'en')
  expect(description).not.toHaveAttribute('dir')
  expect(description).toHaveClass('written')
})

it('leaves collections unmarked when the visitor reads the main language', () => {
  render(
    <IntlProvider locale="en">
      <HelpCenterCategoryGrid categories={[category(1)]} />
    </IntlProvider>
  )
  const name = screen.getByRole('heading', { name: 'General' })
  expect(name).not.toHaveAttribute('lang')
  expect(name).not.toHaveAttribute('dir')
})

it('gives an article body in another language its own direction, so its tables and lists keep their order', () => {
  expect(contentBodyProps('en', 'ar')).toEqual({ lang: 'en', dir: 'ltr' })
  expect(contentBodyProps('ar', 'en')).toEqual({ lang: 'ar', dir: 'rtl' })
  expect(contentBodyProps('pt-br', 'ar')).toEqual({ lang: 'pt-BR', dir: 'ltr' })
  expect(contentBodyProps('ar', 'ar')).toEqual({})
  expect(contentBodyProps(undefined, 'ar')).toEqual({})
})
