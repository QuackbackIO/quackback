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

import { HelpCenterCategoryGrid } from '../help-center-category-grid'
import { contentLangProps } from '@/lib/shared/i18n'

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
  // Its language is known, so it reads in that language's direction.
  expect(name).toHaveAttribute('dir', 'ltr')
  const description = screen.getByText('Getting started.')
  expect(description).toHaveAttribute('lang', 'en')
  expect(description).toHaveAttribute('dir', 'ltr')
})

it('marks collections with their language when the visitor reads the main language too', () => {
  render(
    <IntlProvider locale="en">
      <HelpCenterCategoryGrid categories={[category(1)]} />
    </IntlProvider>
  )
  const name = screen.getByRole('heading', { name: 'General' })
  expect(name).toHaveAttribute('lang', 'en')
  expect(name).toHaveAttribute('dir', 'ltr')
})

it('gives text in a known language that language and its direction, whatever the page is in', () => {
  expect(contentLangProps('en')).toEqual({ lang: 'en', dir: 'ltr' })
  expect(contentLangProps('ar')).toEqual({ lang: 'ar', dir: 'rtl' })
  expect(contentLangProps('pt-br')).toEqual({ lang: 'pt-BR', dir: 'ltr' })
  expect(contentLangProps(undefined)).toEqual({})
})

it('uses the configured default locale in collection links instead of hardcoding en', () => {
  render(
    <IntlProvider locale="th">
      <HelpCenterCategoryGrid categories={[category(2)]} locale="th" />
    </IntlProvider>
  )
  expect(screen.getByRole('link')).toHaveAttribute('href', '/hc/th/collections/1-general')
})
