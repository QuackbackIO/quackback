// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const mutateAsync = vi.fn()
vi.mock('@/lib/client/mutations/status', () => ({
  useStatusDowntimeAction: () => ({ mutateAsync, isPending: false }),
}))
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

import { NotPostedActions, PastIncidentAction } from '../not-posted-actions'

function renderIn(ui: React.ReactElement) {
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      {ui}
    </IntlProvider>
  )
}

const time = (d: Date) =>
  new Intl.DateTimeFormat('en', { hour: '2-digit', minute: '2-digit' }).format(d)

describe('NotPostedActions', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 2, 9, 46, 10))
    mutateAsync.mockReset()
  })
  afterEach(() => {
    vi.useRealTimers()
    cleanup()
  })

  it('names who Post emails, and says Post when nobody would be', () => {
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 1284, postBlockedReason: null }}
      />
    )
    expect(screen.getByRole('button', { name: 'Post and email 1,284' })).toBeTruthy()
    cleanup()
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 0, postBlockedReason: null }}
      />
    )
    expect(screen.getByRole('button', { name: 'Post' })).toBeTruthy()
    cleanup()
    // Notify off on the incident page.
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 12, postBlockedReason: null }}
        notify={false}
      />
    )
    expect(screen.getByRole('button', { name: 'Post' })).toBeTruthy()
  })

  it('posts in one click, with the Notify choice', async () => {
    mutateAsync.mockResolvedValue({ ok: true, incidentId: 'status_incident_9', emailed: true })
    const onPosted = vi.fn()
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 3, postBlockedReason: null }}
        onPosted={onPosted}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Post and email 3' }))
    await waitFor(() => expect(onPosted).toHaveBeenCalledWith('status_incident_9'))
    expect(mutateAsync).toHaveBeenCalledWith({
      action: 'post',
      id: 'status_downtime_1',
      notifySubscribers: true,
    })
  })

  it('suggests a Snooze about 30 minutes ahead on the quarter hour, and sends that time', async () => {
    mutateAsync.mockResolvedValue({ ok: true })
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 0, postBlockedReason: null }}
      />
    )
    const suggested = new Date(2026, 11, 2, 10, 15)
    const button = screen.getByRole('button', { name: `Snooze until ${time(suggested)}` })
    fireEvent.click(button)
    await waitFor(() => expect(mutateAsync).toHaveBeenCalled())
    expect(mutateAsync).toHaveBeenCalledWith({
      action: 'snooze',
      id: 'status_downtime_1',
      until: suggested,
    })
  })

  it('leaves Snooze out for one that does not post by itself, and keeps it for one that will', () => {
    for (const reason of ['never_up', 'not_verifiable', 'config_changed', 'hidden'] as const) {
      renderIn(
        <NotPostedActions
          incident={{ id: 'status_downtime_1', subscriberCount: 0, postBlockedReason: reason }}
        />
      )
      expect(screen.queryAllByRole('button', { name: /snooze/i })).toEqual([])
      expect(screen.getByRole('button', { name: 'Post' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Not an outage' })).toBeTruthy()
      cleanup()
    }
    for (const reason of [null, 'not_checked', 'source_unavailable', 'maintenance'] as const) {
      renderIn(
        <NotPostedActions
          incident={{ id: 'status_downtime_1', subscriberCount: 0, postBlockedReason: reason }}
        />
      )
      expect(screen.queryAllByRole('button', { name: /snooze/i })).toHaveLength(2)
      cleanup()
    }
  })

  it('says why a stale Snooze was refused for one that does not post by itself', async () => {
    mutateAsync.mockResolvedValue({
      ok: false,
      code: 'HELD',
      reason: 'never_up',
      message: 'Held',
    })
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 0, postBlockedReason: null }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: /^Snooze until \d/ }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      'It does not post by itself, so there is nothing to snooze.'
    )
  })

  it('dismisses as Not an outage', async () => {
    mutateAsync.mockResolvedValue({ ok: true })
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 0, postBlockedReason: null }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Not an outage' }))
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({ action: 'dismiss', id: 'status_downtime_1' })
    )
  })

  it('shows a refusal inline with the time it posted', async () => {
    const postedAt = new Date(2026, 11, 2, 9, 51)
    mutateAsync.mockResolvedValue({
      ok: false,
      code: 'ALREADY_POSTED',
      postedAt: postedAt.toISOString(),
      message: 'Already posted',
    })
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 0, postBlockedReason: null }}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Not an outage' }))
    expect((await screen.findByRole('alert')).textContent).toBe(
      `Already posted at ${time(postedAt)}.`
    )
  })

  it('runs beforeAct first and stops when it fails', async () => {
    const beforeAct = vi.fn().mockResolvedValue(false)
    renderIn(
      <NotPostedActions
        incident={{ id: 'status_downtime_1', subscriberCount: 0, postBlockedReason: null }}
        beforeAct={beforeAct}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Post' }))
    await waitFor(() => expect(beforeAct).toHaveBeenCalled())
    expect(mutateAsync).not.toHaveBeenCalled()
  })
})

describe('PastIncidentAction', () => {
  afterEach(cleanup)
  const ended = {
    id: 'status_downtime_2',
    endedAt: '2026-12-02T09:00:00Z',
    monitorDeleted: false,
  }

  it('offers Post as past incident for a recovered one, and Undo dismissal for a dismissed one', async () => {
    mutateAsync.mockResolvedValue({ ok: true, incidentId: 'status_incident_3', emailed: false })
    renderIn(<PastIncidentAction downtime={{ ...ended, state: 'not_posted' }} />)
    fireEvent.click(screen.getByRole('button', { name: 'Post as past incident' }))
    await waitFor(() =>
      expect(mutateAsync).toHaveBeenCalledWith({ action: 'post_past', id: 'status_downtime_2' })
    )
    cleanup()
    renderIn(<PastIncidentAction downtime={{ ...ended, state: 'dismissed' }} />)
    expect(screen.queryByRole('button', { name: 'Post as past incident' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Undo dismissal' })).toBeTruthy()
  })
})
