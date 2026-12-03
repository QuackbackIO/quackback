// @vitest-environment happy-dom
/**
 * The uptime bar's days used to be `title` attributes on plain spans: no
 * keyboard reach, no touch, no accessible name. Each day is now a button
 * named by its date, worst status and uptime, the bar is a single tab stop
 * with arrow-key movement, and one shared tooltip follows the day in view.
 *
 * At phone width 90 days were under 3px each. Below the `sm` breakpoint the
 * bar shows the last 30: CSS hides the older days (so server rendering needs
 * no width), the labels give the range each width shows, and the keyboard
 * never lands on a hidden day.
 *
 * Each day's name says in words what its colour shows (uptime, worst status,
 * incidents), and a day with nothing measured reads as no data.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { IntlProvider } from 'react-intl'
import {
  StatusUptimeBar,
  StatusUptimeRangeLabels,
  type StatusUptimeDay,
} from '../status-uptime-bar'

afterEach(cleanup)

const days: StatusUptimeDay[] = [
  { date: '2026-10-01', worstStatus: 'operational', uptimePct: 100, incidents: 0 },
  { date: '2026-10-02', worstStatus: 'partial_outage', uptimePct: 99.5, incidents: 1 },
  { date: '2026-10-03', worstStatus: 'major_outage', uptimePct: 97.25, incidents: 2 },
]

function renderBar(locale = 'en', messages: Record<string, string> = {}) {
  return render(
    <IntlProvider locale={locale} defaultLocale="en" messages={messages}>
      <StatusUptimeBar days={days} componentName="API" />
    </IntlProvider>
  )
}

describe('StatusUptimeBar', () => {
  it('names every day by its date, uptime, worst status and incidents', () => {
    renderBar()
    expect(screen.getByRole('group', { name: 'API uptime, last 3 days' })).toBeInTheDocument()
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual([
      'Oct 1: 100% uptime, Operational, no incidents',
      'Oct 2: 99.5% uptime, Partial outage, 1 incident',
      'Oct 3: 97.25% uptime, Major outage, 2 incidents',
    ])
  })

  it('is one tab stop, on the latest day, and arrow keys move between days', async () => {
    renderBar()
    const user = userEvent.setup()
    const buttons = screen.getAllByRole('button')
    expect(buttons.filter((b) => b.tabIndex === 0)).toEqual([buttons[2]])

    await user.tab()
    expect(buttons[2]).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(buttons[1]).toHaveFocus()
    expect(buttons[1].tabIndex).toBe(0)
    expect(buttons[2].tabIndex).toBe(-1)
    await user.keyboard('{Home}')
    expect(buttons[0]).toHaveFocus()
    await user.keyboard('{End}')
    expect(buttons[2]).toHaveFocus()
  })

  it('shows the focused day in the tooltip', async () => {
    renderBar()
    const user = userEvent.setup()
    await user.tab()
    await user.keyboard('{ArrowLeft}')
    expect(
      await screen.findByText('Oct 2: 99.5% uptime, Partial outage, 1 incident')
    ).toBeInTheDocument()
  })

  it('opens a day on a tap, and a tap on another day moves it there', async () => {
    renderBar()
    const user = userEvent.setup()
    const [first, second] = screen.getAllByRole('button')
    await user.pointer({ keys: '[TouchA]', target: first })
    expect(
      await screen.findByText('Oct 1: 100% uptime, Operational, no incidents')
    ).toBeInTheDocument()
    await user.pointer({ keys: '[TouchA]', target: second })
    expect(
      await screen.findByText('Oct 2: 99.5% uptime, Partial outage, 1 incident')
    ).toBeInTheDocument()
    expect(screen.queryByText('Oct 1: 100% uptime, Operational, no incidents')).toBeNull()
  })

  it('opens a day on a click even when the press does not focus it', async () => {
    renderBar()
    const [first] = screen.getAllByRole('button')
    await act(async () => {
      fireEvent.click(first)
    })
    expect(
      await screen.findByText('Oct 1: 100% uptime, Operational, no incidents')
    ).toBeInTheDocument()
  })

  it('formats uptime for the locale instead of with a fixed decimal point', () => {
    renderBar('de', {
      'portal.status.uptime.dayMeasured':
        '{day}: {pct} % verfügbar, {label}, {incidents, plural, =0 {keine Vorfälle} one {# Vorfall} other {# Vorfälle}}',
    })
    expect(screen.getAllByRole('button')[1].getAttribute('aria-label')).toBe(
      '2. Okt.: 99,5 % verfügbar, Partial outage, 1 Vorfall'
    )
  })

  it('reads a day with nothing measured as no data, in a muted bar', () => {
    render(
      <IntlProvider locale="en" defaultLocale="en">
        <StatusUptimeBar
          days={[{ date: '2026-10-01', worstStatus: 'operational', uptimePct: null, incidents: 0 }]}
          componentName="API"
        />
      </IntlProvider>
    )
    const day = screen.getByRole('button')
    expect(day.getAttribute('aria-label')).toBe('Oct 1: No data')
    expect(day).toHaveClass('bg-muted')
  })
})

/** 90 days: the 60 oldest at 99% uptime, the last 30 at 100%. */
const ninetyDays: StatusUptimeDay[] = Array.from({ length: 90 }, (_, i) => ({
  date: new Date(Date.UTC(2026, 6, 13 + i)).toISOString().slice(0, 10),
  worstStatus: i < 60 ? 'degraded_performance' : 'operational',
  uptimePct: i < 60 ? 99 : 100,
  incidents: 0,
}))

function renderNinetyDays() {
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <StatusUptimeBar days={ninetyDays} componentName="API" />
    </IntlProvider>
  )
}

function setViewportWidth(width: number) {
  ;(
    window as unknown as { happyDOM: { setViewport(viewport: { width: number }): void } }
  ).happyDOM.setViewport({ width })
}

describe('StatusUptimeBar on a small screen', () => {
  afterEach(() => setViewportWidth(1024))

  it('renders every day and hides all but the last 30 below the sm breakpoint', () => {
    renderNinetyDays()
    const buttons = screen.getAllByRole('button')
    expect(buttons).toHaveLength(90)
    for (const older of buttons.slice(0, 60)) expect(older).toHaveClass('hidden', 'sm:block')
    for (const recent of buttons.slice(60)) expect(recent).not.toHaveClass('hidden')
  })

  it('labels the range each width shows', () => {
    render(
      <IntlProvider locale="en" defaultLocale="en">
        <StatusUptimeRangeLabels days={90} />
      </IntlProvider>
    )
    expect(screen.getByText('30 days ago')).toHaveClass('sm:hidden')
    expect(screen.getByText('90 days ago')).toHaveClass('hidden', 'sm:inline')
    expect(screen.getByText('Today')).toBeInTheDocument()
  })

  it('keeps the keyboard on the days a small screen shows', async () => {
    setViewportWidth(390)
    renderNinetyDays()
    expect(screen.getByRole('group', { name: 'API uptime, last 30 days' })).toBeInTheDocument()
    const user = userEvent.setup()
    const buttons = screen.getAllByRole('button')

    await user.tab()
    expect(buttons[89]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(buttons[60]).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(buttons[60]).toHaveFocus()
    await user.keyboard('{End}')
    expect(buttons[89]).toHaveFocus()
  })

  it('reaches every day on a wide screen', async () => {
    renderNinetyDays()
    expect(screen.getByRole('group', { name: 'API uptime, last 90 days' })).toBeInTheDocument()
    const user = userEvent.setup()
    const buttons = screen.getAllByRole('button')
    await user.tab()
    await user.keyboard('{Home}')
    expect(buttons[0]).toHaveFocus()
  })

  it('puts the tab stop back on the latest day when the screen narrows past it', async () => {
    renderNinetyDays()
    const user = userEvent.setup()
    const buttons = screen.getAllByRole('button')
    await user.tab()
    await user.keyboard('{Home}')
    expect(buttons[0].tabIndex).toBe(0)

    act(() => setViewportWidth(390))

    expect(buttons[0].tabIndex).toBe(-1)
    expect(buttons[89].tabIndex).toBe(0)
  })
})
