// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "disableIframePageLoading": true, "handleDisabledFileLoadingAsSuccess": true } }
/**
 * The preview follows what is being edited. Closed, it shows one moment at a
 * time above the launcher (the greeting, a reply or an update) by driving the
 * real launcher handle with sample data, and editing a field brings its
 * moment forward.
 */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { handle, routeContext } = vi.hoisted(() => {
  const handle = {
    el: null as unknown,
    setOpen: vi.fn(),
    setVisible: vi.fn(),
    setColors: vi.fn(),
    setUnread: vi.fn(),
    setGreeting: vi.fn(),
    setWhatsNew: vi.fn(),
    setReplyPreview: vi.fn(),
    setLabel: vi.fn(),
    setPlacement: vi.fn(),
    reveal: vi.fn(),
    remove: vi.fn(),
  }
  const routeContext = {
    settings: {
      name: 'Acme',
      featureFlags: { feedback: true, changelog: true, supportInbox: true },
      brandingConfig: {},
    },
  }
  return { handle, routeContext }
})

vi.mock('../../../../../../../../packages/widget/src/core/launcher', () => ({
  createLauncher: () => handle,
}))

vi.mock('@tanstack/react-router', async () => {
  const actual =
    await vi.importActual<typeof import('@tanstack/react-router')>('@tanstack/react-router')
  return {
    ...actual,
    useHydrated: () => true,
    useRouter: () => ({ invalidate: vi.fn() }),
    useRouteContext: (opts?: { select?: (context: never) => unknown }) =>
      opts?.select ? opts.select(routeContext as never) : routeContext,
    useChildMatches: () => [],
    Outlet: () => null,
    Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  }
})

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

vi.mock('@/lib/client/mutations/settings', () => ({
  useUpdateWidgetConfig: () => ({ mutateAsync: vi.fn(async () => ({})), isPending: false }),
  useUploadWidgetHeroImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteWidgetHeroImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

const { WidgetSettingsGate } =
  await import('@/components/admin/settings/widget/widget-settings-page')

function renderPage(config: Record<string, unknown> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['settings', 'widgetConfig'], {
    enabled: true,
    position: 'bottom-right',
    launcherGreeting: 'Need a hand?',
    tabs: { home: true, messenger: true, feedback: true, changelog: true },
    home: {},
    ...config,
  })
  client.setQueryData(['admin', 'boards'], [])
  client.setQueryData(['admin', 'onboarding'], { hasWidgetInstalled: false })
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <QueryClientProvider client={client}>
        <WidgetSettingsGate />
      </QueryClientProvider>
    </IntlProvider>
  )
}

const segment = (name: string) => screen.getByRole('button', { name })
const lastCall = <T,>(fn: { mock: { calls: T[][] } }) => fn.mock.calls.at(-1)

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: false }))
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  document.body.innerHTML = ''
})

describe('preview moments', () => {
  it('offers the moments only while the preview is closed', async () => {
    renderPage()
    expect(segment('Open').getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('group', { name: 'Shown above the launcher' })).toBeNull()
    fireEvent.click(segment('Closed'))
    expect(lastCall(handle.setOpen)).toEqual([false])
    const group = screen.getByRole('group', { name: 'Shown above the launcher' })
    expect(group.textContent).toBe('GreetingReplyUpdate')
    expect(
      screen.getByText('One shows at a time: a reply first, then an update, then your greeting.')
    ).toBeTruthy()
  })

  it('drives the launcher with the greeting, a sample reply, then a sample update', async () => {
    renderPage()
    fireEvent.click(segment('Closed'))
    expect(lastCall(handle.setGreeting)).toEqual(['Need a hand?'])
    expect(lastCall(handle.setUnread)).toEqual([0, 0])

    fireEvent.click(segment('Reply'))
    expect(lastCall(handle.setReplyPreview)?.[0]).toMatchObject({ card: true })
    expect(lastCall(handle.setGreeting)).toEqual([''])
    expect(lastCall(handle.setUnread)).toEqual([1, 0])

    fireEvent.click(segment('Update'))
    // Nothing stored: updates show as a dot, with no card.
    expect(lastCall(handle.setReplyPreview)).toEqual([null])
    expect(lastCall(handle.setWhatsNew)).toEqual([null])
    expect(lastCall(handle.setUnread)).toEqual([2, 2])
  })

  it("shows the sample What's new card when updates show as a card", async () => {
    renderPage({ changelog: { announceOnLauncher: true } })
    fireEvent.click(segment('Closed'))
    fireEvent.click(segment('Update'))
    expect(lastCall(handle.setWhatsNew)?.[0]).toMatchObject({
      count: 2,
      entry: { title: 'Your next update' },
    })
  })

  it('brings the edited moment forward and closes the preview', async () => {
    renderPage({ changelog: { announceOnLauncher: false } })
    fireEvent.click(screen.getByRole('radio', { name: 'Card' }))
    await waitFor(() => expect(segment('Update').getAttribute('aria-pressed')).toBe('true'))
    expect(segment('Closed').getAttribute('aria-pressed')).toBe('true')
    expect(lastCall(handle.setWhatsNew)?.[0]).toMatchObject({ count: 2 })

    fireEvent.click(await screen.findByRole('radio', { name: 'Full message' }))
    await waitFor(() => expect(segment('Reply').getAttribute('aria-pressed')).toBe('true'))
    expect(lastCall(handle.setReplyPreview)?.[0]).toMatchObject({ full: true })

    act(() => {
      screen.getByLabelText('Launcher greeting').focus()
    })
    expect(segment('Greeting').getAttribute('aria-pressed')).toBe('true')
  })

  it('offers no Update moment while the Changelog tab is off', async () => {
    renderPage({ tabs: { home: true, messenger: true, feedback: true, changelog: false } })
    fireEvent.click(segment('Closed'))
    const group = screen.getByRole('group', { name: 'Shown above the launcher' })
    expect(group.textContent).toBe('GreetingReply')
  })
})
