// @vitest-environment happy-dom
/**
 * A monitor's response-time chart on the public page is opt-in: a row shows
 * one only when the page carries a series for it (the monitor's chart is
 * turned on). The words say what the chart shows, so screen readers and the
 * cached page have it before the drawing loads; the drawing itself is
 * decorative and drawn with a gap for hours with nothing measured.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import type { StatusComponentId } from '@quackback/ids'
import { StatusComponentsList } from '../status-components-list'
import { StatusResponseTime, type StatusResponseTimePoint } from '../status-response-time'
import StatusResponseChart from '../status-response-chart'

afterEach(cleanup)

const HOUR = 3_600_000
const start = Date.UTC(2026, 11, 1, 0)
function points(values: Array<number | null>): StatusResponseTimePoint[] {
  return values.map((p50Ms, i) => ({
    hourStart: new Date(start + i * HOUR).toISOString(),
    p50Ms,
  }))
}

const intl = (node: React.ReactNode) => (
  <IntlProvider locale="en" defaultLocale="en">
    {node}
  </IntlProvider>
)

describe('StatusResponseTime', () => {
  it('says the typical time and the range in words', () => {
    render(intl(<StatusResponseTime points={points([100, null, 300, 200])} />))
    expect(
      screen.getByText(
        'Response time over the last 24 hours: typically 200 ms, from 100 ms to 300 ms.'
      )
    ).toBeTruthy()
  })

  it('renders nothing with nothing measured', () => {
    const { container } = render(intl(<StatusResponseTime points={points([null, null])} />))
    expect(container.innerHTML).toBe('')
  })
})

describe('StatusResponseChart', () => {
  it('breaks the line where an hour has nothing measured, hidden from screen readers', () => {
    const { container } = render(
      <StatusResponseChart points={points([100, 120, null, 200, 180, null, 90])} />
    )
    const svg = container.querySelector('svg')!
    expect(svg.getAttribute('aria-hidden')).toBe('true')
    // Two runs of hours drawn as lines, and a lone hour as a dot.
    expect(svg.querySelectorAll('path')).toHaveLength(2)
    expect(svg.querySelectorAll('circle')).toHaveLength(1)
  })
})

describe('the services list', () => {
  const api = {
    id: 'status_component_1' as StatusComponentId,
    name: 'Checkout API',
    description: null,
    status: 'operational' as const,
    showUptime: false,
  }
  const web = { ...api, id: 'status_component_2' as StatusComponentId, name: 'Website' }

  it('charts only the services the page sends a series for', () => {
    const { container } = render(
      intl(
        <StatusComponentsList
          groups={[]}
          ungroupedComponents={[api, web]}
          uptimeByComponentId={new Map()}
          responseTimeByComponentId={new Map([[api.id, points([120, 140])]])}
        />
      )
    )
    expect(container.querySelectorAll('[data-response-time]')).toHaveLength(1)
    expect(screen.getByText(/typically 130 ms/)).toBeTruthy()
  })

  it('charts nothing when no series is sent, the default', () => {
    const { container } = render(
      intl(
        <StatusComponentsList
          groups={[]}
          ungroupedComponents={[api, web]}
          uptimeByComponentId={new Map()}
        />
      )
    )
    expect(container.querySelectorAll('[data-response-time]')).toHaveLength(0)
  })
})
