// @vitest-environment happy-dom
/**
 * NotificationMatrixForm's mount fetch.
 *
 * The portal preferences page's loader now fetches this data itself (folded
 * into the document response, same session/principal lookup the parent
 * layout already pays for) and hands it down as `initialPreferences`. The
 * form must use that seed instead of firing its own request; admin's
 * settings page has no such loader and keeps fetching on mount.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render as baseRender, screen, cleanup, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createAutosaveMutationCache } from '@/lib/client/autosave'

const getNotificationPreferencesFn = vi.hoisted(() => vi.fn())
const updateNotificationPreferencesFn = vi.hoisted(() => vi.fn())
const toastError = vi.hoisted(() => vi.fn())
vi.mock('@/lib/server/functions/user', () => ({
  getNotificationPreferencesFn: (...args: unknown[]) => getNotificationPreferencesFn(...args),
  updateNotificationPreferencesFn: (...args: unknown[]) => updateNotificationPreferencesFn(...args),
}))
vi.mock('sonner', () => ({ toast: { error: toastError } }))

function render(ui: React.ReactElement) {
  const client = new QueryClient({
    mutationCache: createAutosaveMutationCache(),
    defaultOptions: { mutations: { retry: false } },
  })
  return baseRender(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en" defaultLocale="en">
        {ui}
      </IntlProvider>
    </QueryClientProvider>
  )
}

import { NotificationMatrixForm } from '../notification-matrix-form'

const preferences = {
  emailStatusChange: true,
  emailNewComment: true,
  emailMuted: false,
  matrix: {},
}

beforeEach(() => {
  getNotificationPreferencesFn.mockReset()
  getNotificationPreferencesFn.mockResolvedValue(preferences)
  updateNotificationPreferencesFn.mockReset()
  toastError.mockReset()
})

afterEach(cleanup)

describe('NotificationMatrixForm', () => {
  it('uses initialPreferences instead of fetching, when the loader already supplied it', async () => {
    render(<NotificationMatrixForm surface="portal" initialPreferences={preferences} />)

    // Renders straight from the seed: the "pause all email" switch is on
    // screen with no loading spinner in between.
    expect(await screen.findByLabelText('Pause all email notifications')).toBeTruthy()
    expect(getNotificationPreferencesFn).not.toHaveBeenCalled()
  })

  it('falls back to its own fetch when no seed is supplied (admin surface)', async () => {
    render(<NotificationMatrixForm surface="admin" />)

    expect(await screen.findByLabelText('Pause all email notifications')).toBeTruthy()
    expect(getNotificationPreferencesFn).toHaveBeenCalledTimes(1)
  })

  it('tells a customer that replies from the team still reach them when email is paused', () => {
    render(<NotificationMatrixForm surface="portal" initialPreferences={preferences} />)
    expect(screen.getByText(/Replies from our team still reach you\./)).toBeTruthy()
  })

  it('keeps that sentence off the team settings, where it does not apply', () => {
    render(<NotificationMatrixForm surface="admin" initialPreferences={preferences} />)
    expect(screen.queryByText(/Replies from our team still reach you/)).toBeNull()
  })

  it('offers in-app and email only, with line tabs', () => {
    render(<NotificationMatrixForm surface="admin" initialPreferences={preferences} />)

    expect(screen.getByText('In-app')).toBeTruthy()
    expect(screen.getByText('Email')).toBeTruthy()
    expect(screen.queryByText('Push')).toBeNull()
    expect(screen.queryByText('Soon')).toBeNull()
    expect(document.querySelector('[data-slot="tabs"]')?.getAttribute('data-variant')).toBe('line')
  })

  it('reverts a failed toggle and shows the one autosave toast', async () => {
    updateNotificationPreferencesFn.mockRejectedValue(new Error('boom'))
    render(<NotificationMatrixForm surface="admin" initialPreferences={preferences} />)

    const toggle = screen.getByLabelText('Pause all email notifications')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)

    await waitFor(() => expect(toastError).toHaveBeenCalledWith("Couldn't save. Try again."))
    expect(toastError).toHaveBeenCalledTimes(1)
    await waitFor(() =>
      expect(
        screen.getByLabelText('Pause all email notifications').getAttribute('aria-checked')
      ).toBe('false')
    )
    expect(screen.queryByText('boom')).toBeNull()
  })

  it('offers no in-app switch for notifications that only ever arrive by email', async () => {
    render(<NotificationMatrixForm surface="admin" initialPreferences={preferences} />)
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Support' }))

    for (const label of ['SLA breach warning', 'SLA breached']) {
      expect(await screen.findByLabelText(`${label} - Email`)).toBeTruthy()
      expect(screen.queryByLabelText(`${label} - In-app`)).toBeNull()
    }
    // A notification that does ring the bell keeps both switches.
    expect(screen.getByLabelText('Ticket assigned - In-app')).toBeTruthy()
    expect(screen.getByLabelText('Ticket assigned - Email')).toBeTruthy()
  })

  it('offers no email switch for the notifications that only ring the bell', async () => {
    render(<NotificationMatrixForm surface="admin" initialPreferences={preferences} />)
    const user = userEvent.setup()
    // Post assigned sits on the Feedback tab, the rest on Support.
    expect(await screen.findByLabelText('Post assigned - In-app')).toBeTruthy()
    expect(screen.queryByLabelText('Post assigned - Email')).toBeNull()
    await user.click(screen.getByRole('tab', { name: 'Support' }))
    for (const label of [
      'AI handed off to you',
      'Ticket internal notes',
      'Linked issue updates',
      'Sending domain verified',
    ]) {
      expect(await screen.findByLabelText(`${label} - In-app`)).toBeTruthy()
      expect(screen.queryByLabelText(`${label} - Email`)).toBeNull()
    }
    // A type that does send email keeps its email switch.
    expect(screen.getByLabelText('Sending domain needs attention - Email')).toBeTruthy()
  })

  it('offers a customer no in-app switch for the ticket receipt, which is email only', async () => {
    render(<NotificationMatrixForm surface="portal" initialPreferences={preferences} />)
    await userEvent.setup().click(screen.getByRole('tab', { name: 'Support' }))

    expect(await screen.findByLabelText('Ticket received - Email')).toBeTruthy()
    expect(screen.queryByLabelText('Ticket received - In-app')).toBeNull()
  })

  it('saves a toggled cell with the full matrix', async () => {
    updateNotificationPreferencesFn.mockResolvedValue({ ...preferences })
    render(<NotificationMatrixForm surface="admin" initialPreferences={preferences} />)

    const cell = screen
      .getAllByRole('switch')
      .find((el) => / - Email$/.test(el.getAttribute('aria-label') ?? ''))!
    expect(cell.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(cell)

    await waitFor(() => expect(updateNotificationPreferencesFn).toHaveBeenCalledTimes(1))
    const { data } = updateNotificationPreferencesFn.mock.calls[0][0] as {
      data: { matrix: Record<string, { email?: boolean; inApp?: boolean }> }
    }
    const entries = Object.values(data.matrix)
    expect(entries).toHaveLength(1)
    expect(entries[0].email).toBe(false)
  })

  it('shows its own saving indicator on the portal, where there is no page header', async () => {
    let resolve!: (v: unknown) => void
    updateNotificationPreferencesFn.mockReturnValue(new Promise((r) => (resolve = r)))
    render(<NotificationMatrixForm surface="portal" initialPreferences={preferences} />)
    expect(screen.queryByRole('status', { name: 'Saving' })).toBeNull()

    fireEvent.click(screen.getByLabelText('Pause all email notifications'))
    expect(await screen.findByRole('status', { name: 'Saving' })).toBeTruthy()

    resolve({ ...preferences, emailMuted: true })
    await waitFor(() => expect(screen.queryByRole('status', { name: 'Saving' })).toBeNull())
  })

  it('leaves the saving indicator to the page header on the admin surface', async () => {
    updateNotificationPreferencesFn.mockReturnValue(new Promise(() => {}))
    render(<NotificationMatrixForm surface="admin" initialPreferences={preferences} />)
    fireEvent.click(screen.getByLabelText('Pause all email notifications'))
    await waitFor(() => expect(updateNotificationPreferencesFn).toHaveBeenCalled())
    expect(screen.queryByRole('status', { name: 'Saving' })).toBeNull()
  })
})

describe('NotificationMatrixForm: setup tips', () => {
  const tipsOff = { ...preferences, matrix: { onboarding_tips: { email: false } } }

  it('stays quiet while setup tips are on', () => {
    render(<NotificationMatrixForm surface="portal" initialPreferences={preferences} />)

    expect(screen.queryByLabelText('Setup tips by email')).toBeNull()
  })

  it('offers the way back after "Stop setup tips", and turns them back on', async () => {
    updateNotificationPreferencesFn.mockImplementation(async ({ data }) => ({
      ...tipsOff,
      ...data,
    }))
    render(<NotificationMatrixForm surface="portal" initialPreferences={tipsOff} />)

    const toggle = screen.getByLabelText('Setup tips by email')
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)

    await waitFor(() =>
      expect(updateNotificationPreferencesFn).toHaveBeenCalledWith({
        data: { matrix: { onboarding_tips: { email: true } } },
      })
    )
    // The row stays put once it is back on, so the change can be seen.
    await waitFor(() =>
      expect(screen.getByLabelText('Setup tips by email').getAttribute('aria-checked')).toBe('true')
    )
  })
})

it('offers a mute per workflow and undo in teammate settings', async () => {
  const seed = { ...preferences, workflows: [{ id: 'workflow_1', name: 'Follow up' }] }
  render(<NotificationMatrixForm surface="admin" initialPreferences={seed} />)
  const toggle = screen.getByRole('switch', { name: 'Follow up' })
  expect(toggle.getAttribute('aria-checked')).toBe('true')
  const matrix = { 'workflow.workflow_1': { inApp: false, email: false } }
  updateNotificationPreferencesFn.mockResolvedValueOnce({ ...preferences, matrix })
  fireEvent.click(toggle)
  await waitFor(() =>
    expect(screen.getByRole('switch', { name: 'Follow up' }).getAttribute('aria-checked')).toBe(
      'false'
    )
  )
  expect(updateNotificationPreferencesFn).toHaveBeenCalledWith({ data: { matrix } })
  updateNotificationPreferencesFn.mockResolvedValueOnce(preferences)
  fireEvent.click(screen.getByRole('switch', { name: 'Follow up' }))
  await waitFor(() =>
    expect(screen.getByRole('switch', { name: 'Follow up' }).getAttribute('aria-checked')).toBe(
      'true'
    )
  )
  expect(updateNotificationPreferencesFn).toHaveBeenLastCalledWith({
    data: { matrix: { 'workflow.workflow_1': { inApp: true, email: true } } },
  })
})

it('sends no workflow choice it did not change', async () => {
  const on = { inApp: true, email: true }
  const seed = {
    ...preferences,
    matrix: { onboarding_tips: { email: false }, 'workflow.one': on, 'workflow.two': on },
    workflows: [{ id: 'one', name: 'Follow up' }],
  }
  updateNotificationPreferencesFn.mockResolvedValue(seed)
  render(<NotificationMatrixForm surface="admin" initialPreferences={seed} />)
  const sent = () => Object.keys(updateNotificationPreferencesFn.mock.lastCall![0].data.matrix)
  fireEvent.click(screen.getByRole('switch', { name: 'Follow up' }))
  await waitFor(() => expect(sent()).toEqual(['onboarding_tips', 'workflow.one']))
  const cell = screen
    .getAllByRole('switch')
    .find((el) => /by email|in.app/i.test(el.getAttribute('aria-label') ?? ''))!
  await waitFor(() => expect(cell.hasAttribute('disabled')).toBe(false))
  fireEvent.click(cell)
  await waitFor(() => expect(updateNotificationPreferencesFn).toHaveBeenCalledTimes(2))
  expect(sent().filter((key) => key.startsWith('workflow.'))).toEqual([])
})
