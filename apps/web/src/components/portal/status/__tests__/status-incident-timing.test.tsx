// @vitest-environment happy-dom
/**
 * A maintenance window is dated by its window, not by when it was created: a
 * window scheduled for next week must never say "Started <today>".
 */
import { render, screen, cleanup } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { afterEach, describe, expect, it } from 'vitest'
import {
  StatusIncidentTiming,
  formatMaintenanceWindow,
  statusIncidentDate,
  type StatusIncidentTimingData,
} from '../status-incident-timing'

afterEach(cleanup)

function renderTiming(incident: StatusIncidentTimingData) {
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <StatusIncidentTiming incident={incident} />
    </IntlProvider>
  )
}

const maintenance = {
  kind: 'maintenance' as const,
  // A creation-time stamp from before the window, which the old page showed
  // as "Started"; the scheduled view must not use it.
  startedAt: '2026-10-01T08:00:00.000Z',
  scheduledStartAt: '2026-10-12T14:00:00.000Z',
  scheduledEndAt: '2026-10-12T16:00:00.000Z',
}

describe('StatusIncidentTiming', () => {
  it('says when a scheduled window is planned for, start to end', () => {
    renderTiming({ ...maintenance, status: 'scheduled' })
    expect(
      screen.getByText('Scheduled for Monday, October 12 · 14:00 – 16:00 UTC')
    ).toBeInTheDocument()
    expect(screen.queryByText(/Started/)).toBeNull()
  })

  it('says when a scheduled window starts when it has no end', () => {
    renderTiming({ ...maintenance, status: 'scheduled', scheduledEndAt: null })
    expect(screen.getByText('Starts Monday, October 12 · 14:00 UTC')).toBeInTheDocument()
  })

  it('says when a running window started, and still shows its window', () => {
    renderTiming({ ...maintenance, status: 'in_progress', startedAt: '2026-10-12T14:02:00.000Z' })
    expect(screen.getByText('Started October 12, 2026 at 14:02 UTC')).toBeInTheDocument()
    expect(
      screen.getByText('Scheduled window: Monday, October 12 · 14:00 – 16:00 UTC')
    ).toBeInTheDocument()
  })

  it('shows the planned window, not the real start, for a window started early', () => {
    renderTiming({ ...maintenance, status: 'in_progress', startedAt: '2026-10-12T10:00:00.000Z' })
    expect(screen.getByText('Started October 12, 2026 at 10:00 UTC')).toBeInTheDocument()
    expect(
      screen.getByText('Scheduled window: Monday, October 12 · 14:00 – 16:00 UTC')
    ).toBeInTheDocument()
  })

  it('says when an incident started', () => {
    renderTiming({
      kind: 'incident',
      status: 'investigating',
      startedAt: '2026-10-12T09:30:00.000Z',
      scheduledStartAt: null,
      scheduledEndAt: null,
    })
    expect(screen.getByText('Started October 12, 2026 at 09:30 UTC')).toBeInTheDocument()
  })

  it("stamps a monitor's incident at detection, and says when it was posted", () => {
    renderTiming({
      kind: 'incident',
      status: 'investigating',
      startedAt: '2026-12-01T09:41:00.000Z',
      postedAt: '2026-12-01T09:51:00.000Z',
      scheduledStartAt: null,
      scheduledEndAt: null,
    })
    expect(
      screen.getByText('Started December 1, 2026 at 09:41 UTC · posted 09:51 UTC')
    ).toBeInTheDocument()
  })

  it('gives a resolved incident its time range and how long it lasted', () => {
    renderTiming({
      kind: 'incident',
      status: 'resolved',
      startedAt: '2026-12-01T09:41:00.000Z',
      resolvedAt: '2026-12-01T10:04:00.000Z',
      postedAt: '2026-12-01T09:51:00.000Z',
      scheduledStartAt: null,
      scheduledEndAt: null,
    })
    expect(screen.getByText('Dec 1, 09:41 to 10:04 UTC · lasted 23 min')).toBeInTheDocument()
  })

  it('names the end day of an incident that crossed midnight UTC', () => {
    renderTiming({
      kind: 'incident',
      status: 'resolved',
      startedAt: '2026-12-01T23:00:00.000Z',
      resolvedAt: '2026-12-02T01:30:00.000Z',
      scheduledStartAt: null,
      scheduledEndAt: null,
    })
    expect(
      screen.getByText('Dec 1, 23:00 to Dec 2, 01:30 UTC · lasted 2 hr 30 min')
    ).toBeInTheDocument()
  })
})

describe('formatMaintenanceWindow', () => {
  it('names the end day when the window crosses midnight UTC', () => {
    expect(
      formatMaintenanceWindow('2026-10-12T22:00:00.000Z', '2026-10-13T02:00:00.000Z', 'en')
    ).toBe('Monday, October 12 · 22:00 – Tuesday, October 13 · 02:00 UTC')
  })
})

describe('statusIncidentDate', () => {
  it('files a maintenance window under when it started, which holds its plan until then', () => {
    // started_at holds the planned start until the window begins.
    const planned = { ...maintenance, startedAt: maintenance.scheduledStartAt }
    expect(statusIncidentDate({ ...planned, status: 'completed' })).toBe(
      maintenance.scheduledStartAt
    )
  })

  it('files a window started early under its real start, not the plan', () => {
    const startedEarly = { ...maintenance, startedAt: '2026-10-11T09:00:00.000Z' }
    expect(statusIncidentDate({ ...startedEarly, status: 'completed' })).toBe(
      '2026-10-11T09:00:00.000Z'
    )
  })
})
