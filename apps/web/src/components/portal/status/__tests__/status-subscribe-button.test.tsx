// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const hoisted = vi.hoisted(() => ({
  session: null as unknown,
  settings: null as unknown,
  openAuthPopover: vi.fn(),
  subscribeStatusFn: vi.fn(),
  unsubscribeStatusFn: vi.fn(),
  requestStatusEmailSubscriptionFn: vi.fn(),
  mineQueryFn: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useSessionContext: () => hoisted.session,
  useWorkspaceSettings: () => hoisted.settings,
}))
vi.mock('@/components/auth/auth-popover-context', () => ({
  useAuthPopoverSafe: () => ({ openAuthPopover: hoisted.openAuthPopover }),
}))
vi.mock('@/lib/server/functions/status-subscriptions', () => ({
  subscribeStatusFn: hoisted.subscribeStatusFn,
  unsubscribeStatusFn: hoisted.unsubscribeStatusFn,
  requestStatusEmailSubscriptionFn: hoisted.requestStatusEmailSubscriptionFn,
}))
vi.mock('sonner', () => ({ toast: hoisted.toast }))
// A native checkbox in place of the Base UI one, whose hidden input beside its
// button lets happy-dom's <label> re-dispatch a click and toggle it twice.
vi.mock('@/components/ui/checkbox', () => ({
  Checkbox: ({
    checked,
    onCheckedChange,
  }: {
    checked?: boolean
    onCheckedChange?: (checked: boolean) => void
  }) => (
    <input
      type="checkbox"
      checked={!!checked}
      onChange={(event) => onCheckedChange?.(event.target.checked)}
    />
  ),
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusKeys: { mySubscription: () => ['status', 'mine'] },
  publicStatusSubscriptionQueries: {
    mine: () => ({ queryKey: ['status', 'mine'], queryFn: hoisted.mineQueryFn }),
  },
  publicStatusPageQueries: {
    get: () => ({
      queryKey: ['status', 'page'],
      queryFn: async () => ({
        snapshot: {
          ungroupedComponents: [{ id: 'status_component_api', name: 'API' }],
          groups: [{ components: [{ id: 'status_component_web', name: 'Website' }] }],
        },
      }),
    }),
  },
}))

import { StatusSubscribeButton } from '../status-subscribe-button'

const PENDING_KEY = 'quackback:pending-status-subscription'
const signedInUser = { user: { id: 'user_1', principalType: 'user' } }

const publicPage = {
  featureFlags: { statusPage: true },
  statusConfig: { enabled: true, audience: 'public' },
}

beforeEach(() => {
  localStorage.clear()
  hoisted.settings = publicPage
  hoisted.openAuthPopover.mockReset()
  hoisted.subscribeStatusFn.mockReset().mockResolvedValue({ subscribed: true })
  hoisted.unsubscribeStatusFn.mockReset().mockResolvedValue({ subscribed: false })
  hoisted.requestStatusEmailSubscriptionFn.mockReset().mockResolvedValue({ requested: true })
  hoisted.mineQueryFn.mockReset().mockResolvedValue({ subscribed: false })
  hoisted.toast.success.mockReset()
  hoisted.toast.error.mockReset()
})
afterEach(cleanup)

function renderButton() {
  return render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <IntlProvider locale="en">
        <StatusSubscribeButton />
      </IntlProvider>
    </QueryClientProvider>
  )
}

async function openDialog() {
  renderButton()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: 'Subscribe' }))
  return user
}

function pendingSubscription() {
  const raw = localStorage.getItem(PENDING_KEY)
  return raw ? (JSON.parse(raw) as { scope: string; componentIds: string[] }) : null
}

it('asks a signed-out visitor for an email, and offers sign-in and the RSS feed', async () => {
  hoisted.session = null
  await openDialog()
  expect(screen.getByLabelText('Email')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument()
  expect(screen.getByRole('link', { name: 'RSS feed' })).toHaveAttribute('href', '/status/feed')
})

it('offers no RSS feed when the page is not public, since a feed reader would get it empty', async () => {
  hoisted.session = null
  hoisted.settings = { ...publicPage, statusConfig: { enabled: true, audience: 'segments' } }
  await openDialog()
  expect(screen.queryByRole('link', { name: 'RSS feed' })).toBeNull()
})

it('asks a signed-in visitor for no email', async () => {
  hoisted.session = { user: { id: 'user_1', principalType: 'user' } }
  await openDialog()
  expect(screen.queryByLabelText('Email')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull()
})

it('keeps its name for screen readers on narrow screens, where the label is visually hidden', async () => {
  hoisted.session = null
  renderButton()
  const label = screen.getByText('Subscribe')
  // display:none would drop the name; sr-only keeps it.
  expect(label).not.toHaveClass('hidden')
  expect(label).toHaveClass('sr-only')
})

describe('signed out', () => {
  beforeEach(() => {
    hoisted.session = null
  })

  it('never asks the server for a subscription it cannot have', async () => {
    renderButton()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(hoisted.mineQueryFn).not.toHaveBeenCalled()
  })

  it('asks for an email subscription to the services chosen, then says to check email', async () => {
    const user = await openDialog()
    expect(screen.getByRole('button', { name: 'Subscribe' })).toBeDisabled()
    await user.type(screen.getByLabelText('Email'), 'you@example.com')
    await user.click(screen.getByRole('radio', { name: /Specific services/ }))
    await user.click(await screen.findByRole('checkbox', { name: 'Website' }))
    await user.click(screen.getByRole('button', { name: 'Subscribe' }))

    await waitFor(() =>
      expect(hoisted.requestStatusEmailSubscriptionFn).toHaveBeenCalledWith({
        data: {
          email: 'you@example.com',
          scope: 'components',
          componentIds: ['status_component_web'],
          incidentId: undefined,
        },
      })
    )
    expect(await screen.findByText('Check your email')).toBeInTheDocument()
    expect(hoisted.subscribeStatusFn).not.toHaveBeenCalled()
    expect(hoisted.openAuthPopover).not.toHaveBeenCalled()
  })

  it('says so when the visitor has asked too often', async () => {
    hoisted.requestStatusEmailSubscriptionFn.mockRejectedValue(
      Object.assign(new Error('Too many requests'), { code: 'RATE_LIMITED' })
    )
    const user = await openDialog()
    await user.type(screen.getByLabelText('Email'), 'you@example.com')
    await user.click(screen.getByRole('button', { name: 'Subscribe' }))
    expect(
      await screen.findByText('Too many requests. Please try again later.')
    ).toBeInTheDocument()
    expect(screen.queryByText('Check your email')).toBeNull()
  })

  it('opens sign-in instead, returning to this page, and keeps the chosen services for after', async () => {
    window.history.replaceState(null, '', '/status')
    const user = await openDialog()
    await user.click(screen.getByRole('radio', { name: /Specific services/ }))
    await user.click(await screen.findByRole('checkbox', { name: 'Website' }))
    await user.click(screen.getByRole('button', { name: 'Sign in' }))

    expect(hoisted.subscribeStatusFn).not.toHaveBeenCalled()
    expect(hoisted.openAuthPopover).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: 'login',
        callbackUrl: '/status?subscribe=resume',
        // Not the dialog's default "vote and comment on feedback".
        description: 'Sign in to get status updates by email.',
      })
    )
    expect(pendingSubscription()).toMatchObject({
      scope: 'components',
      componentIds: ['status_component_web'],
    })
    expect(hoisted.toast.error).not.toHaveBeenCalled()
  })

  it('subscribes as soon as a sign-in finishes in the dialog', async () => {
    const user = await openDialog()
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    const { onSuccess } = hoisted.openAuthPopover.mock.calls[0][0] as { onSuccess: () => void }

    onSuccess()

    await waitFor(() =>
      expect(hoisted.subscribeStatusFn).toHaveBeenCalledWith({
        data: { scope: 'page', componentIds: [] },
      })
    )
    expect(localStorage.getItem(PENDING_KEY)).toBeNull()
  })
})

describe('back from signing in', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/')
  })

  it('completes the subscription the visitor chose before signing in', async () => {
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ scope: 'page', componentIds: [], savedAt: Date.now() })
    )
    window.history.replaceState(null, '', '/status?subscribe=resume')
    hoisted.session = signedInUser
    renderButton()
    await waitFor(() =>
      expect(hoisted.subscribeStatusFn).toHaveBeenCalledWith({
        data: { scope: 'page', componentIds: [] },
      })
    )
    expect(localStorage.getItem(PENDING_KEY)).toBeNull()
    expect(window.location.search).toBe('')
    await waitFor(() => expect(hoisted.toast.success).toHaveBeenCalled())
  })

  it('shows Subscribed even when a read of the old state was in flight', async () => {
    // Back in the magic link's tab, the first read and the subscribe start
    // together; the read answers "not subscribed" after the subscribe lands.
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ scope: 'page', componentIds: [], savedAt: Date.now() })
    )
    window.history.replaceState(null, '', '/status?subscribe=resume')
    let answerFirstRead: (value: { subscribed: boolean }) => void = () => {}
    hoisted.mineQueryFn
      .mockImplementationOnce(() => new Promise((resolve) => (answerFirstRead = resolve)))
      .mockResolvedValue({ subscribed: true })
    hoisted.session = signedInUser
    renderButton()

    await waitFor(() => expect(hoisted.toast.success).toHaveBeenCalled())
    answerFirstRead({ subscribed: false })

    expect(await screen.findByRole('button', { name: 'Subscribed' })).toBeTruthy()
  })

  it('leaves a choice alone after a sign-in that did not come from subscribing', async () => {
    // The visitor closed the sign-in dialog, then signed in from the header.
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ scope: 'page', componentIds: [], savedAt: Date.now() })
    )
    window.history.replaceState(null, '', '/status')
    hoisted.session = signedInUser
    renderButton()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(hoisted.subscribeStatusFn).not.toHaveBeenCalled()
    expect(hoisted.toast.success).not.toHaveBeenCalled()
  })

  it('drops a choice left from a sign-in abandoned long ago', async () => {
    localStorage.setItem(
      PENDING_KEY,
      JSON.stringify({ scope: 'page', componentIds: [], savedAt: Date.now() - 31 * 60 * 1000 })
    )
    window.history.replaceState(null, '', '/status?subscribe=resume')
    hoisted.session = signedInUser
    renderButton()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(hoisted.subscribeStatusFn).not.toHaveBeenCalled()
    expect(localStorage.getItem(PENDING_KEY)).toBeNull()
  })

  it('sends a visitor whose session lapsed back through sign-in instead of failing', async () => {
    hoisted.session = signedInUser
    hoisted.subscribeStatusFn.mockRejectedValue(new Error('Authentication required'))
    const user = await openDialog()
    await user.click(screen.getByRole('button', { name: 'Subscribe' }))
    await waitFor(() => expect(hoisted.openAuthPopover).toHaveBeenCalled())
    expect(pendingSubscription()).toMatchObject({ scope: 'page' })
    expect(hoisted.toast.error).not.toHaveBeenCalled()
  })
})

describe('subscribed', () => {
  beforeEach(() => {
    hoisted.session = signedInUser
    hoisted.mineQueryFn.mockResolvedValue({ subscribed: true })
  })

  it('asks before unsubscribing', async () => {
    renderButton()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Subscribed' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('Unsubscribe from status updates?')
    expect(hoisted.unsubscribeStatusFn).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Stay subscribed' }))
    expect(hoisted.unsubscribeStatusFn).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: 'Subscribed' }))
    await user.click(await screen.findByRole('button', { name: 'Unsubscribe' }))
    await waitFor(() => expect(hoisted.unsubscribeStatusFn).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(hoisted.toast.success).toHaveBeenCalled())
  })

  it('says so when unsubscribing fails, and leaves the dialog open to retry', async () => {
    hoisted.unsubscribeStatusFn.mockRejectedValue(new Error('boom'))
    renderButton()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Subscribed' }))
    await user.click(await screen.findByRole('button', { name: 'Unsubscribe' }))
    await waitFor(() =>
      expect(hoisted.toast.error).toHaveBeenCalledWith('Could not unsubscribe. Please try again.')
    )
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })
})
