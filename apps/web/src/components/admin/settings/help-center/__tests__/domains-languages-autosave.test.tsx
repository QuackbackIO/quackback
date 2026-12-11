// @vitest-environment happy-dom
import { IntlProvider } from 'react-intl'
import type { ReactElement, ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { DEFAULT_HELP_CENTER_CONFIG } from '@/lib/server/domains/settings/settings.types'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = { billingEnabled: false }
    return opts?.select ? opts.select(context as never) : context
  },
}))

const fns = vi.hoisted(() => ({
  updateChrome: vi.fn(),
}))

vi.mock('@/components/admin/settings/section-domain-card', () => ({
  SectionDomainSettingsCard: () => null,
}))
vi.mock('@/lib/server/functions/help-center-settings', () => ({
  updateHelpCenterConfigFn: vi.fn(),
  updateHelpCenterSeoFn: vi.fn(),
  updateHelpCenterLocaleChromeFn: fns.updateChrome,
}))
vi.mock('@/lib/server/functions/help-center', () => ({ listArticlesFn: vi.fn() }))

vi.mock('@/lib/client/queries/settings', () => ({
  settingsQueries: {
    helpCenterConfig: () => ({ queryKey: ['hc-config'] }),
  },
}))
vi.mock('@/lib/client/queries/help-center', () => ({
  helpCenterQueries: { categories: () => ({ queryKey: ['hc-cats'], queryFn: async () => [] }) },
}))

const { createAutosaveMutationCache } = await import('@/lib/client/autosave')
const { DomainsLanguagesTab, LocaleRow } = await import('../domains-languages-tab')

const config = {
  ...DEFAULT_HELP_CENTER_CONFIG,
  domain: { domain: null, verifiedAt: null },
  locales: {
    ...DEFAULT_HELP_CENTER_CONFIG.locales,
    additional: ['de' as const],
    chrome: {
      de: {
        homepageTitle: 'Wie können wir helfen?',
        homepageDescription: '',
        searchPlaceholder: '',
      },
    },
  },
}

function renderTab() {
  return renderIn(<DomainsLanguagesTab config={config} />)
}

function renderIn(ui: ReactElement) {
  const client = new QueryClient({
    mutationCache: createAutosaveMutationCache(),
    defaultOptions: { queries: { retry: false } },
  })
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <IntlProvider locale="en">{children}</IntlProvider>
    </QueryClientProvider>
  )
  return render(ui, { wrapper: Wrapper })
}

function typeAndBlur(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } })
  fireEvent.blur(input)
}

beforeEach(() => {
  fns.updateChrome.mockResolvedValue({})
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('Help Center domains and languages autosave', () => {
  it('has no per-card Save buttons', () => {
    renderTab()
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
  })

  describe('language chrome', () => {
    function openChrome() {
      renderIn(
        <LocaleRow
          locale="de"
          chrome={config.locales.chrome.de}
          onDisable={vi.fn()}
          disabling={false}
        />
      )
      fireEvent.click(screen.getByRole('button', { name: 'Edit texts' }))
    }

    it('saves changed texts on blur', async () => {
      openChrome()
      typeAndBlur(screen.getByPlaceholderText('Search placeholder'), 'Suchen')
      await waitFor(() => expect(fns.updateChrome).toHaveBeenCalledTimes(1))
      expect(fns.updateChrome).toHaveBeenCalledWith({
        data: {
          locale: 'de',
          chrome: {
            homepageTitle: 'Wie können wir helfen?',
            homepageDescription: '',
            searchPlaceholder: 'Suchen',
          },
        },
      })
    })

    it('never sends an empty homepage title', async () => {
      openChrome()
      typeAndBlur(screen.getByPlaceholderText('Homepage title'), '   ')
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(fns.updateChrome).not.toHaveBeenCalled()
      expect(screen.getByRole('alert').textContent).toMatch(/title/i)
    })

    it('raises the shared toast exactly once when the save fails', async () => {
      fns.updateChrome.mockRejectedValue(new Error('boom'))
      openChrome()
      typeAndBlur(screen.getByPlaceholderText('Search placeholder'), 'Suchen')
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
      await new Promise((resolve) => setTimeout(resolve, 30))
      expect(toastError).toHaveBeenCalledTimes(1)
      expect(toastError).toHaveBeenCalledWith("Couldn't save. Try again.")
    })
  })

  // Redirect rules are deprecated and hidden from settings.
  it('does not show redirect rules', async () => {
    renderTab()
    expect(await screen.findByText('Indexing')).toBeTruthy()
    expect(screen.queryByText('Redirect rules')).toBeNull()
    expect(screen.queryByRole('textbox', { name: 'Redirect path' })).toBeNull()
  })
})
