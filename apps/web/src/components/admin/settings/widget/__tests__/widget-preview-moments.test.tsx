// @vitest-environment happy-dom
// @vitest-environment-options { "settings": { "disableIframePageLoading": true, "handleDisabledFileLoadingAsSuccess": true } }
/**
 * The preview follows what is being edited, with no controls of its own.
 * Launcher card controls close it on their moment above the launcher (the
 * greeting, a reply or an update), driving the real launcher handle with
 * sample data; cards that change the open widget open it.
 */
import type { ReactNode } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { handle, routeContext, launcherOpts } = vi.hoisted(() => {
  const handle = {
    el: null as unknown,
    setOpen: vi.fn(),
    setVisible: vi.fn(),
    setColors: vi.fn(),
    setScheme: vi.fn(),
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
  const launcherOpts = { current: null as null | { onClick: () => void } }
  return { handle, routeContext, launcherOpts }
})

vi.mock('../../../../../../../../packages/widget/src/core/launcher', () => ({
  createLauncher: (opts: { onClick: () => void }) => {
    launcherOpts.current = opts
    return handle
  },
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
    Link: ({ children }: { children: ReactNode }) => <a>{children}</a>,
  }
})

vi.mock('next-themes', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

vi.mock('@/lib/client/mutations/settings', () => ({
  useUpdateWidgetConfig: () => ({ mutateAsync: vi.fn(async () => ({})), isPending: false }),
  useUploadWidgetHeroImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useDeleteWidgetHeroImage: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

const { WidgetSettingsPage } =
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
        <WidgetSettingsPage />
      </QueryClientProvider>
    </IntlProvider>
  )
}

const lastCall = <T,>(fn: { mock: { calls: T[][] } }) => fn.mock.calls.at(-1)
const focus = (el: HTMLElement) => act(() => el.focus())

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

describe('preview follows what is being edited', () => {
  it('has no state controls of its own and starts open', () => {
    renderPage()
    expect(lastCall(handle.setOpen)).toEqual([true])
    for (const name of ['Open', 'Closed', 'Greeting', 'Reply', 'Update']) {
      expect(screen.queryByRole('button', { name })).toBeNull()
    }
    expect(screen.queryByRole('group', { name: 'Shown above the launcher' })).toBeNull()
    expect(screen.queryByText(/One shows at a time/)).toBeNull()
  })

  it('says where the greeting shows', () => {
    renderPage()
    expect(
      screen.getByText('Shows after a few seconds, not on phones. Leave blank for none.')
    ).toBeTruthy()
  })

  it('closes on the greeting when the greeting field is focused', () => {
    renderPage()
    focus(screen.getByLabelText('Launcher greeting'))
    expect(lastCall(handle.setOpen)).toEqual([false])
    expect(lastCall(handle.setGreeting)).toEqual(['Need a hand?'])
    expect(lastCall(handle.setUnread)).toEqual([0, 0])
  })

  it('closes when the button label is focused', () => {
    renderPage()
    focus(screen.getByLabelText('Button label'))
    expect(lastCall(handle.setOpen)).toEqual([false])
  })

  it('shows each Replies style as it is picked', async () => {
    renderPage({ messenger: { replyAlerts: 'preview' } })
    fireEvent.click(await screen.findByRole('radio', { name: 'Full message' }))
    await waitFor(() => expect(lastCall(handle.setReplyPreview)?.[0]).toMatchObject({ full: true }))
    expect(lastCall(handle.setOpen)).toEqual([false])
    expect(lastCall(handle.setGreeting)).toEqual([''])
    expect(lastCall(handle.setUnread)).toEqual([1, 0])

    fireEvent.click(screen.getByRole('radio', { name: 'Badge only' }))
    await waitFor(() => expect(lastCall(handle.setReplyPreview)).toEqual([null]))
    expect(lastCall(handle.setUnread)).toEqual([1, 0])
  })

  it('signs the reply card with the Messenger team name, else the workspace name', async () => {
    renderPage({ messenger: { replyAlerts: 'preview', teamName: 'Support Crew' } })
    fireEvent.click(await screen.findByRole('radio', { name: 'Full message' }))
    await waitFor(() =>
      expect(lastCall(handle.setReplyPreview)?.[0]).toMatchObject({
        strings: { header: 'Alex from Support Crew' },
      })
    )
  })

  it('falls back to the workspace name when no team name is set', async () => {
    renderPage({ messenger: { replyAlerts: 'preview' } })
    fireEvent.click(await screen.findByRole('radio', { name: 'Full message' }))
    await waitFor(() =>
      expect(lastCall(handle.setReplyPreview)?.[0]).toMatchObject({
        strings: { header: 'Alex from Acme' },
      })
    )
  })

  it('shows a dot for updates as a dot, and the sample card for updates as a card', async () => {
    renderPage({ changelog: { announceOnLauncher: false } })
    fireEvent.click(screen.getByRole('radio', { name: 'Dot' }))
    await waitFor(() => expect(lastCall(handle.setUnread)).toEqual([2, 2]))
    expect(lastCall(handle.setOpen)).toEqual([false])
    expect(lastCall(handle.setWhatsNew)).toEqual([null])

    fireEvent.click(screen.getByRole('radio', { name: 'Card' }))
    await waitFor(() =>
      expect(lastCall(handle.setWhatsNew)?.[0]).toMatchObject({
        count: 2,
        entry: { title: 'Your next update' },
      })
    )
    expect(lastCall(handle.setUnread)).toEqual([2, 2])
  })

  it('shows the chosen tile again when it is picked again', async () => {
    renderPage({ changelog: { announceOnLauncher: true } })
    const card = screen.getByRole('radio', { name: 'Card' })
    fireEvent.click(card)
    await waitFor(() => expect(lastCall(handle.setWhatsNew)?.[0]).toMatchObject({ count: 2 }))
    // The visitor dismissed it in the preview.
    handle.setWhatsNew(null)
    fireEvent.click(card)
    await waitFor(() => expect(lastCall(handle.setWhatsNew)?.[0]).toMatchObject({ count: 2 }))
  })

  it('opens when a card that changes the open widget is edited', () => {
    renderPage()
    focus(screen.getByLabelText('Launcher greeting'))
    expect(lastCall(handle.setOpen)).toEqual([false])
    // A pointer press, as the switch keeps its click to itself.
    const feedbackTab = screen.getByRole('switch', { name: 'Feedback tab' })
    fireEvent.pointerDown(feedbackTab)
    focus(feedbackTab)
    fireEvent.click(feedbackTab)
    expect(lastCall(handle.setOpen)).toEqual([true])

    focus(screen.getByLabelText('Launcher greeting'))
    expect(lastCall(handle.setOpen)).toEqual([false])
    focus(document.getElementById('home-greeting')!)
    expect(lastCall(handle.setOpen)).toEqual([true])
  })

  it('opens and closes when the preview launcher is clicked', () => {
    renderPage()
    expect(lastCall(handle.setOpen)).toEqual([true])
    act(() => launcherOpts.current!.onClick())
    expect(lastCall(handle.setOpen)).toEqual([false])
    act(() => launcherOpts.current!.onClick())
    expect(lastCall(handle.setOpen)).toEqual([true])
  })

  it('offers no update moment while the Changelog tab is off', () => {
    renderPage({ tabs: { home: true, messenger: true, feedback: true, changelog: false } })
    for (const name of ['Dot', 'Card']) {
      expect(screen.getByRole('radio', { name }).hasAttribute('data-disabled')).toBe(true)
    }
    expect(screen.getByText('Turn on the Changelog tab to use this.')).toBeTruthy()
  })
})
