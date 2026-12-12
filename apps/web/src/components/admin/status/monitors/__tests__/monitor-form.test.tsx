// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const createMutate = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useCreateStatusComponent: () => ({ mutateAsync: createMutate, isPending: false }),
  useUpdateStatusComponent: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useTestStatusMonitorNow: () => ({ mutate: vi.fn(), isPending: false, data: undefined }),
}))
vi.mock('@/lib/client/hooks/use-segments-queries', () => ({
  useSegments: () => ({ data: [], isLoading: false }),
}))
vi.mock('@/lib/client/hooks/use-team-members', () => ({
  useAdminTeamMembers: () => ({
    data: [
      { id: 'principal_ada', name: 'Ada', email: 'ada@example.com' },
      { id: 'principal_bo', name: 'Bo', email: 'bo@example.com' },
    ],
  }),
}))
vi.mock('@/lib/client/queries/status', () => ({
  statusComponentQueries: { list: () => ({ queryKey: ['components'] }) },
  statusMonitorQueries: { health: () => ({ queryKey: ['health'] }) },
}))

import { MonitorForm } from '../monitor-form'
import type { StatusComponentAdmin, StatusMonitorHealthList } from '@/lib/client/queries/status'

function health(
  limits: Partial<StatusMonitorHealthList['limits']> = {},
  upgrade: StatusMonitorHealthList['upgrade'] = null
) {
  return {
    monitors: [],
    limits: {
      maxMonitors: null,
      usedMonitors: 0,
      minIntervalSeconds: 60,
      maxLocations: null,
      ...limits,
    },
    locationLabel: null,
    locations: [],
    upgrade,
  } as StatusMonitorHealthList
}

function renderForm(
  h: StatusMonitorHealthList = health(),
  original: StatusComponentAdmin | null = null
) {
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <MonitorForm original={original} groups={[]} health={h} defaultGroupId={null} />
    </IntlProvider>
  )
}

const tile = (container: HTMLElement, type: string) =>
  container.querySelector(`[data-type-tile="${type}"]`) as HTMLElement

beforeEach(() => createMutate.mockReset())
afterEach(cleanup)

describe('<MonitorForm>', () => {
  it('starts on HTTP(S) with a URL, Test now and the publish choice', () => {
    renderForm()
    expect(screen.getByLabelText('URL')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Test now' })).toBeTruthy()
    expect(screen.getByText('When it goes Down')).toBeTruthy()
  })

  it("lets the workspace's own words keep their direction", () => {
    const { container } = renderForm()
    for (const id of ['monitor-name', 'monitor-public-name', 'monitor-description']) {
      expect(container.querySelector(`#${id}`)?.getAttribute('dir'), id).toBe('auto')
    }
  })

  it('swaps the URL for the ping URL and a grace period on Heartbeat', () => {
    const { container } = renderForm()
    fireEvent.click(tile(container, 'heartbeat'))
    expect(screen.queryByLabelText('URL')).toBeNull()
    expect(screen.getByText('Your ping URL is shown when you save.')).toBeTruthy()
    expect(screen.getByLabelText('Grace period')).toBeTruthy()
  })

  it('swaps the URL for a host and port on Port, with the certificate warning only for TLS', () => {
    const { container } = renderForm()
    fireEvent.click(tile(container, 'port'))
    expect(screen.queryByLabelText('URL')).toBeNull()
    expect(screen.queryByText('Advanced')).toBeNull()
    expect(screen.getByLabelText('Host')).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Port' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Test now' })).toBeTruthy()
    expect(screen.queryByText('Certificate expiry warning')).toBeNull()
    expect(screen.getByText('Use TLS and check the certificate')).toBeTruthy()
    fireEvent.submit(container.querySelector('form')!)
    expect(screen.getByText('Enter the host to check.')).toBeTruthy()
    expect(screen.getByText('Enter a port from 1 to 65535.')).toBeTruthy()
    expect(createMutate).not.toHaveBeenCalled()
  })

  it('shows a saved TLS Port check with its certificate warning', () => {
    const original = {
      id: 'status_comp_db',
      groupId: null,
      name: 'Mail',
      description: null,
      status: 'operational',
      position: 0,
      showUptime: true,
      segmentIds: [],
      checkType: 'port',
      visibility: 'everyone',
      publicName: null,
      pausedAt: null,
      intervalSeconds: 60,
      publishMode: 'confirm_first',
      downStatus: 'major_outage',
      escalationMinutes: 10,
      checkConfig: {
        host: 'mail.example.com',
        port: 994,
        tls: true,
        certExpiryWarnDays: [14, 3],
        secretHeaderNames: [],
      },
      graceSeconds: null,
      downAlertRecipients: null,
      upAlertRecipients: null,
    } as unknown as StatusComponentAdmin
    renderForm(health(), original)
    expect((screen.getByLabelText('Host') as HTMLInputElement).value).toBe('mail.example.com')
    expect((screen.getByRole('textbox', { name: 'Port' }) as HTMLInputElement).value).toBe('994')
    expect(screen.getByText('Certificate expiry warning')).toBeTruthy()
  })

  it('asks for a domain name, record type and DNS server on DNS', () => {
    const { container } = renderForm()
    fireEvent.click(tile(container, 'dns'))
    expect(screen.queryByLabelText('URL')).toBeNull()
    expect(screen.getByLabelText('Domain name')).toBeTruthy()
    expect(screen.getByLabelText('Record type')).toBeTruthy()
    expect(screen.getByLabelText('DNS server')).toBeTruthy()
    expect(screen.queryByText('Certificate expiry warning')).toBeNull()
    expect(screen.getByLabelText('Monitoring interval')).toBeTruthy()
  })

  it('collapses to the names, group and visibility on Manual', () => {
    const { container } = renderForm()
    fireEvent.click(tile(container, 'manual'))
    expect(screen.queryByLabelText('URL')).toBeNull()
    expect(screen.queryByText('Monitoring interval')).toBeNull()
    expect(screen.queryByText('Alerts')).toBeNull()
    expect(screen.queryByText('When it goes Down')).toBeNull()
    expect(screen.getByLabelText('Friendly name')).toBeTruthy()
    expect(screen.getByLabelText('Name on status page')).toBeTruthy()
  })

  it("shows the chosen type's hint once, under the type picker", () => {
    const { container } = renderForm()
    expect(screen.getByText('Checks the status code')).toBeTruthy()
    expect(screen.queryByText('Checks a name resolves')).toBeNull()
    fireEvent.click(tile(container, 'dns'))
    expect(screen.getByText('Checks a name resolves')).toBeTruthy()
    expect(screen.queryByText('Checks the status code')).toBeNull()
  })

  it('gives Manual a whole row when the type picker is two columns wide', () => {
    const { container } = renderForm()
    expect(tile(container, 'manual').className).toContain('col-span-2')
    expect(tile(container, 'http').className).not.toContain('col-span-2')
  })

  it('locks the checked types with a lock when the plan has no room left', () => {
    const { container } = renderForm(health({ maxMonitors: 3, usedMonitors: 3 }))
    expect(tile(container, 'http').querySelector('svg')).toBeTruthy()
    expect(
      tile(container, 'http').querySelector('[role="radio"]')!.hasAttribute('data-disabled')
    ).toBe(true)
    expect(tile(container, 'manual').querySelector('svg')).toBeNull()
  })

  it('asks how it shows when Down in the When it goes Down card, not the status page card', () => {
    const { container } = renderForm()
    const statusCard = container.querySelector('[data-status-page-card]') as HTMLElement
    const whenDown = container.querySelector('[data-when-down-card]') as HTMLElement
    expect(statusCard.textContent).not.toContain('When down, show as')
    expect(whenDown.textContent).toContain('When down, show as')
    expect(whenDown.textContent).toContain('Confirm first')
    expect(whenDown.textContent).toContain('Post automatically')
  })

  it('folds Advanced into the Check card', () => {
    const { container } = renderForm()
    const check = container.querySelector('[data-check-card]') as HTMLElement
    expect(check.textContent).toContain('Advanced')
  })

  it('says what is missing on save and sends nothing', () => {
    const { container } = renderForm()
    fireEvent.submit(container.querySelector('form')!)
    expect(screen.getByText('Enter a friendly name.')).toBeTruthy()
    expect(screen.getByText('Enter the URL to check.')).toBeTruthy()
    expect(createMutate).not.toHaveBeenCalled()

    fireEvent.change(screen.getByLabelText('URL'), { target: { value: 'example.com' } })
    expect(screen.getByText('Enter a full http:// or https:// URL.')).toBeTruthy()
  })

  it('folds the status page card to one line when Hidden', () => {
    const { container } = renderForm()
    const card = container.querySelector('[data-status-page-card]') as HTMLElement
    fireEvent.click(
      Array.from(card.querySelectorAll('label')).find((l) => l.textContent === 'Hidden')!
    )
    expect(screen.getByText('Hidden: alerts only, never on the status page')).toBeTruthy()
    expect(screen.queryByLabelText('Name on status page')).toBeNull()
    expect(screen.queryByText('When it goes Down')).toBeNull()
  })

  it('shows the checked monitors left on the plan', () => {
    renderForm(health({ maxMonitors: 10, usedMonitors: 7 }))
    expect(screen.getByText('3 checked monitors left of 10 on your plan.')).toBeTruthy()
  })

  it('names the plan with checked monitors and starts on Manual when the plan has none', () => {
    const { container } = renderForm(
      health({ maxMonitors: 0 }, { planName: 'Pro', canUpgrade: true })
    )
    expect(tile(container, 'http').textContent).toContain('Pro')
    expect(tile(container, 'manual').querySelector('[data-checked]')).toBeTruthy()
    expect(screen.getByText(/Checked monitors come with the Pro plan\./)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Upgrade' })).toBeTruthy()
  })

  it('shows no count on a plan without a limit', () => {
    const { container } = renderForm()
    expect(container.querySelector('[data-plan-line]')).toBeNull()
  })

  it('offers Down and Up alert recipients for a Heartbeat, without the certificate warning', () => {
    const { container } = renderForm()
    expect(container.querySelector('[data-alert-recipients="down-alerts"]')).toBeTruthy()
    expect(screen.getByText('Certificate expiry warning')).toBeTruthy()
    fireEvent.click(tile(container, 'heartbeat'))
    expect(screen.getByText('Down alerts')).toBeTruthy()
    expect(screen.getByText('Up alerts')).toBeTruthy()
    expect(screen.queryByText('Certificate expiry warning')).toBeNull()
  })

  it('lists teammates for chosen recipients, and asks for one before saving', () => {
    const original = {
      id: 'status_comp_api',
      groupId: null,
      name: 'Acme API',
      description: null,
      status: 'operational',
      position: 0,
      showUptime: true,
      segmentIds: [],
      checkType: 'heartbeat',
      visibility: 'everyone',
      publicName: null,
      pausedAt: null,
      intervalSeconds: 300,
      publishMode: 'confirm_first',
      downStatus: 'major_outage',
      escalationMinutes: 10,
      checkConfig: null,
      graceSeconds: null,
      downAlertRecipients: ['principal_ada'],
      upAlertRecipients: null,
    } as unknown as StatusComponentAdmin
    const { container } = renderForm(health(), original)
    const down = container.querySelector('[data-alert-recipients="down-alerts"]') as HTMLElement
    const ada = down.querySelector('[data-teammate="principal_ada"]') as HTMLElement
    expect(ada.textContent).toBe('Ada')
    expect(ada.querySelector('[role="checkbox"]')!.getAttribute('aria-checked')).toBe('true')
    expect(down.textContent).toContain('Bo')

    fireEvent.click(ada.querySelector('[role="checkbox"]')!)
    fireEvent.submit(container.querySelector('form')!)
    expect(screen.getByText('Choose at least one teammate, or turn these alerts off.')).toBeTruthy()
  })

  describe('locations', () => {
    const NL = { id: 'builtin', label: 'Netherlands' }
    const VA = { id: 'us-va', label: 'Virginia' }
    const SG = { id: 'sg', label: 'Singapore' }
    const withLocations = (
      locations: Array<{ id: string; label: string }>,
      maxLocations: number | null = null
    ) => ({ ...health({ maxLocations }), locations }) as StatusMonitorHealthList

    const box = (container: HTMLElement, label: string) =>
      Array.from(container.querySelectorAll('[data-location-option]'))
        .find((l) => l.textContent === label)!
        .querySelector('[role="checkbox"]') as HTMLElement

    it('names the one location checks run from, and says nothing when it has no name', () => {
      const one = withLocations([NL, VA], 1)
      const { container } = renderForm({ ...one, locationLabel: 'Netherlands' })
      expect(container.querySelector('[data-checked-from-locations]')).toBeNull()
      expect(screen.getByText('From Netherlands')).toBeTruthy()

      cleanup()
      const unnamed = renderForm(one)
      expect(unnamed.container.querySelector('[data-checked-from]')).toBeNull()
    })

    it('checks from every location by default, Down when a majority fail', () => {
      const { container } = renderForm(withLocations([NL, VA, SG]))
      expect(screen.getByText('Checked from')).toBeTruthy()
      for (const name of ['Netherlands', 'Virginia', 'Singapore']) {
        expect(box(container, name).getAttribute('aria-checked')).toBe('true')
      }
      expect(screen.getByText('of 3 locations fail')).toBeTruthy()
      expect(screen.getByLabelText('Locations that must fail').textContent).toBe('2')
      expect(container.querySelector('[data-checked-from]')).toBeNull()

      fireEvent.click(box(container, 'Singapore'))
      expect(screen.getByText('of 2 locations fail')).toBeTruthy()
      fireEvent.click(box(container, 'Virginia'))
      // One location left: it cannot be unchecked, and there is no X to choose.
      expect(box(container, 'Netherlands').getAttribute('data-disabled')).not.toBeNull()
      expect(screen.queryByText(/locations fail/)).toBeNull()
    })

    it('starts with the locations the plan allows and holds the rest back', () => {
      const { container } = renderForm(withLocations([NL, VA, SG], 2))
      expect(box(container, 'Netherlands').getAttribute('aria-checked')).toBe('true')
      expect(box(container, 'Virginia').getAttribute('aria-checked')).toBe('true')
      expect(box(container, 'Singapore').getAttribute('aria-checked')).toBe('false')
      expect(box(container, 'Singapore').getAttribute('data-disabled')).not.toBeNull()
      expect(screen.getByText('Your plan checks each monitor from up to 2 locations.')).toBeTruthy()
    })
  })
})
