// @vitest-environment happy-dom
/**
 * Overall uptime is the mean of the shown services' uptime over each range,
 * skipping a service with nothing measured in it (the rule for new services
 * is in lib/shared/__tests__/status-uptime.test.ts). A phone gets the longest
 * range alone.
 */
import { afterEach, expect, it } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { StatusOverallUptime, overallUptime } from '../status-overall-uptime'

afterEach(cleanup)

const DAY = 24 * 60 * 60 * 1000
const measured = { h24: DAY, d7: 7 * DAY, d30: 30 * DAY, d90: 90 * DAY }

const series = [
  { uptime: { h24: 99, d7: 99.8, d30: 99.9, d90: 99.95 }, measuredMs: measured },
  { uptime: { h24: 100, d7: 100, d30: 100, d90: 99.85 }, measuredMs: measured },
  {
    uptime: { h24: null, d7: null, d30: null, d90: null },
    measuredMs: { h24: 0, d7: 0, d30: 0, d90: 0 },
  },
]

it('averages the services measured in a range', () => {
  expect(overallUptime(series, 'h24')).toBe(99.5)
  expect(overallUptime([series[2]], 'd90')).toBeNull()
})

it('lists every range wide, and the longest alone on a phone', () => {
  const { container } = render(
    <IntlProvider locale="en" defaultLocale="en">
      <StatusOverallUptime series={series} />
    </IntlProvider>
  )
  const [wide, phone] = container.querySelectorAll('p > span')
  expect(wide).toHaveClass('hidden', 'sm:inline')
  expect(wide.textContent).toBe(
    'Overall uptime: 99.50% last 24 hours · 99.90% 7 days · 99.95% 30 days · 99.90% 90 days'
  )
  expect(phone).toHaveClass('sm:hidden')
  expect(phone.textContent).toBe('Overall uptime 99.90% over 90 days')
})

it('renders nothing with nothing measured', () => {
  const { container } = render(
    <IntlProvider locale="en" defaultLocale="en">
      <StatusOverallUptime series={[series[2]]} />
    </IntlProvider>
  )
  expect(container).toBeEmptyDOMElement()
})
