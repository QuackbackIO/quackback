// @vitest-environment happy-dom
/**
 * A component group's header rolls its components up to one worst status and
 * counts its services, both in words. A group with a problem opens whatever
 * its default, so the affected service is in view. Each row shows its uptime
 * beside its name for the range its bar shows, and the bars' date range is
 * given once, under the list.
 */
import { afterEach, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import type { StatusComponentGroupId, StatusComponentId } from '@quackback/ids'
import { StatusComponentsList, type StatusComponentUptime } from '../status-components-list'
import type { StatusComponentStatus } from '@/lib/server/domains/status'

afterEach(cleanup)

function component(id: string, name: string, status: StatusComponentStatus, showUptime = false) {
  return {
    id: id as StatusComponentId,
    name,
    description: null,
    status,
    showUptime,
  }
}

function renderList(
  groups: Parameters<typeof StatusComponentsList>[0]['groups'],
  uptime = new Map<string, StatusComponentUptime>(),
  ungrouped: Parameters<typeof StatusComponentsList>[0]['ungroupedComponents'] = []
) {
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <StatusComponentsList
        groups={groups}
        ungroupedComponents={ungrouped}
        uptimeByComponentId={uptime}
      />
    </IntlProvider>
  )
}

it('names a group header by its service count and worst status as well as its name', () => {
  renderList([
    {
      id: 'status_group_1' as StatusComponentGroupId,
      name: 'Core services',
      collapsed: false,
      components: [
        component('status_component_1', 'API', 'operational'),
        component('status_component_2', 'Webhooks', 'partial_outage'),
      ],
    },
  ])
  expect(
    screen.getByRole('button', { name: 'Core services 2 services Partial outage' })
  ).toBeInTheDocument()
})

it('opens a collapsed group with a problem, and keeps a healthy one closed', () => {
  renderList([
    {
      id: 'status_group_1' as StatusComponentGroupId,
      name: 'Checkout',
      collapsed: true,
      components: [component('status_component_1', 'Checkout API', 'major_outage')],
    },
    {
      id: 'status_group_2' as StatusComponentGroupId,
      name: 'Core',
      collapsed: true,
      components: [component('status_component_2', 'Search', 'operational')],
    },
  ])
  expect(screen.getByText('Checkout API')).toBeVisible()
  expect(screen.queryByText('Search')).toBeNull()
})

it('shows uptime beside the name for each width, and the range once under the list', () => {
  const days = Array.from({ length: 90 }, (_, i) => ({
    date: new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10),
    worstStatus: 'operational' as const,
    uptimePct: 100,
    incidents: 0,
  }))
  renderList(
    [],
    new Map([
      ['status_component_1', { days, uptime: { d30: 100, d90: 98.917 } }],
      ['status_component_2', { days, uptime: { d30: 99.5, d90: 99.5 } }],
    ]),
    [
      component('status_component_1', 'Checkout API', 'operational', true),
      component('status_component_2', 'Payments', 'operational', true),
    ]
  )
  expect(screen.getByText('98.92%')).toHaveClass('hidden', 'sm:inline')
  expect(screen.getByText('100.00%')).toHaveClass('sm:hidden')
  expect(screen.getAllByText('90 days ago')).toHaveLength(1)
  expect(screen.getAllByText('Today')).toHaveLength(1)
})
