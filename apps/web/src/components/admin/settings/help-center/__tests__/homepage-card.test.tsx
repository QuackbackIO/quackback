// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish } from '@/test/english-intl'
import { DEFAULT_HELP_CENTER_CONFIG } from '@/lib/server/domains/settings/settings.types'

const mocks = vi.hoisted(() => ({ updateConfig: vi.fn(), updateChrome: vi.fn() }))

vi.mock('@/lib/server/functions/settings-texts', () => ({
  getHelpCenterTextLanguagesFn: () => new Promise(() => {}),
}))
vi.mock('@/lib/server/functions/settings-texts-drafts', () => ({
  draftHelpCenterTextsFn: vi.fn(),
}))
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useRouter: () => ({ invalidate: vi.fn() }),
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => true }))
vi.mock('@/lib/client/mutations/settings', () => ({
  useUpdateHelpCenterConfig: () => ({ mutate: mocks.updateConfig }),
  useUpdateHelpCenterLocaleChrome: () => ({ mutate: mocks.updateChrome }),
}))

const { HomepageCard } = await import('../homepage-card')
const { settingsTextsQueries } = await import('@/lib/client/queries/settings-texts')

function show() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const query = settingsTextsQueries.helpCenter()
  client.setQueryData(query.queryKey, {
    defaultLanguage: 'en',
    extra: ['de'],
    held: [],
    canTranslate: true,
  })
  const config = {
    ...DEFAULT_HELP_CENTER_CONFIG,
    homepageTitle: 'Help',
    homepageDescription: 'Guides',
    locales: {
      ...DEFAULT_HELP_CENTER_CONFIG.locales,
      additional: ['de'],
      chrome: {
        de: { homepageTitle: 'Hilfe', homepageDescription: '', searchPlaceholder: 'Suchen' },
      },
    },
  }
  return renderInEnglish(
    <QueryClientProvider client={client}>
      <HomepageCard config={config} />
    </QueryClientProvider>
  )
}

function type(label: string, value: string) {
  const input = screen.getByLabelText(label)
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}

beforeEach(() => vi.clearAllMocks())
afterEach(cleanup)

describe('the help center homepage card', () => {
  it("saves the default language's texts to the help center itself", () => {
    show()
    type('Title', ' Help center ')
    expect(mocks.updateConfig.mock.calls[0][0]).toEqual({
      homepageTitle: 'Help center',
      homepageDescription: 'Guides',
    })
    expect(mocks.updateChrome).not.toHaveBeenCalled()
  })

  it('never saves a blank default title', () => {
    show()
    type('Title', '  ')
    expect(mocks.updateConfig.mock.calls[0][0]).toEqual({ homepageDescription: 'Guides' })
  })

  it("saves another language's texts to that language, with or without a title", () => {
    show()
    fireEvent.click(screen.getByRole('tab', { name: 'Deutsch' }))
    type('Title', '')
    expect(mocks.updateChrome.mock.calls[0][0]).toEqual({
      locale: 'de',
      chrome: { homepageTitle: '', homepageDescription: '', searchPlaceholder: 'Suchen' },
    })
    expect(mocks.updateConfig).not.toHaveBeenCalled()
  })
})
