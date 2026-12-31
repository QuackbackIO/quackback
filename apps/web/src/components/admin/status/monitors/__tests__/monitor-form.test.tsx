// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const createMutate = vi.fn()
const updateMutate = vi.fn()
const testMutate = vi.fn()
const segmentList = vi.fn<() => { id: string; name: string }[]>(() => [])

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: React.ReactNode; to: string }) => (
    <a href={to}>{children}</a>
  ),
}))
vi.mock('@/lib/client/mutations/status', () => ({
  useCreateStatusComponent: () => ({ mutateAsync: createMutate, isPending: false }),
  useUpdateStatusComponent: () => ({ mutateAsync: updateMutate, isPending: false }),
  useTestStatusMonitorNow: () => ({ mutate: testMutate, isPending: false, data: undefined }),
}))
vi.mock('@/lib/client/hooks/use-segments-queries', () => ({
  useAdminSegments: () => ({ data: segmentList(), isLoading: false }),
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
  original: StatusComponentAdmin | null = null,
  groups: Array<{ id: string; name: string; shareIncident?: boolean }> = []
) {
  return render(
    <IntlProvider locale="en" defaultLocale="en" onError={() => {}}>
      <MonitorForm original={original} groups={groups} health={h} defaultGroupId={null} />
    </IntlProvider>
  )
}

const tile = (container: HTMLElement, type: string) =>
  container.querySelector(`[data-type-tile="${type}"]`) as HTMLElement

beforeEach(() => {
  createMutate.mockReset().mockResolvedValue({ id: 'new', checkType: 'http' })
  updateMutate.mockReset().mockResolvedValue({ id: 'saved', checkType: 'http' })
  testMutate.mockReset()
  segmentList.mockReset()
})
function clickButton(name: RegExp | string) {
  fireEvent.click(screen.getByRole('button', { name }))
}
function toggleSharing() {
  fireEvent.click(screen.getByRole('switch', { name: 'Show on status page' }))
}
const fill = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
afterEach(cleanup)

describe('<MonitorForm>', () => {
  it('starts new URL checks privately, with team alerts but without public settings', () => {
    renderForm()
    expect(screen.getByLabelText('URL')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Test now' })).toBeTruthy()
    expect(screen.getByText('Team only')).toBeTruthy()
    expect(screen.getByText('Team alerts')).toBeTruthy()
    expect(screen.queryByLabelText('Minutes before it posts')).toBeNull()
    expect(screen.queryByText('Certificate expiry warning')).toBeNull()
    expect(screen.queryByText('Group')).toBeNull()
  })

  it("lets the workspace's own words keep their direction", () => {
    const { container } = renderForm()
    toggleSharing()
    clickButton('Use a different public name')
    clickButton(/Public display/)
    for (const id of ['monitor-name', 'monitor-public-name', 'monitor-description']) {
      expect(container.querySelector(`#${id}`)?.getAttribute('dir'), id).toBe('auto')
    }
  })

  it('swaps the URL for the ping URL and a grace period on Heartbeat', () => {
    const { container } = renderForm()
    fireEvent.click(tile(container, 'heartbeat'))
    expect(screen.queryByLabelText('URL')).toBeNull()
    expect(screen.getByText('Your ping URL is shown when you save.')).toBeTruthy()
    expect(screen.getByText('Automatic · 1 min')).toBeTruthy()
    expect(screen.queryByLabelText('Grace period')).toBeNull()
    clickButton(/Grace period/)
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
    clickButton(/Team alerts/)
    expect(screen.getByText('Certificate expiry warning')).toBeTruthy()
  })

  it('asks for a domain name, record type and DNS server on DNS', () => {
    const { container } = renderForm()
    fireEvent.click(tile(container, 'dns'))
    expect(screen.queryByLabelText('URL')).toBeNull()
    expect(screen.getByLabelText('Domain name')).toBeTruthy()
    expect(screen.getByLabelText('Record type')).toBeTruthy()
    expect(screen.queryByLabelText('DNS server')).toBeNull()
    clickButton(/DNS server/)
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
    expect(
      screen.getByRole('switch', { name: 'Show on status page' }).getAttribute('aria-checked')
    ).toBe('true')
    clickButton('Use a different public name')
    expect(screen.getByLabelText('Name on status page')).toBeTruthy()
  })

  it('offers one Website / API choice and preserves the keyword payload', () => {
    const { container } = renderForm()
    expect(container.querySelectorAll('[data-type-tile]')).toHaveLength(6)
    expect(tile(container, 'keyword')).toBeNull()
    fill('URL', 'https://example.com/health')
    expect(screen.getByLabelText('Friendly name')).toHaveProperty('value', 'example.com')
    fireEvent.click(screen.getByRole('checkbox', { name: 'Check for text on the page' }))
    clickButton('Test now')
    expect(testMutate).not.toHaveBeenCalled()
    expect(screen.getByText('Enter the text to look for.')).toBeTruthy()
    fill('Keyword', 'Healthy')
    clickButton('Test now')
    expect(testMutate.mock.calls[0][0]).toMatchObject({
      keyword: { text: 'Healthy', mode: 'present', caseInsensitive: true },
    })
    fireEvent.submit(container.querySelector('form')!)
    expect(createMutate.mock.calls[0][0]).toMatchObject({
      name: 'example.com',
      monitor: {
        checkType: 'keyword',
        visibility: 'hidden',
        check: { keyword: { text: 'Healthy', mode: 'present' } },
      },
    })
  })
  it('preserves a typed name when the target changes, and allows grouping a private check', () => {
    const { container } = renderForm(health(), null, [{ id: 'group', name: 'Core' }])
    expect(screen.getByLabelText('Group')).toBeTruthy()
    fill('URL', 'https://demo.example.com')
    fill('Friendly name', 'Checkout')
    fill('URL', 'https://example.com/health')
    expect(screen.getByLabelText('Friendly name')).toHaveProperty('value', 'Checkout')
    fireEvent.submit(container.querySelector('form')!)
    expect(createMutate.mock.calls[0][0].monitor.visibility).toBe('hidden')
  })
  it('offers only Manual at capacity and explains why', () => {
    const { container } = renderForm(health({ maxMonitors: 3, usedMonitors: 3 }))
    expect(tile(container, 'http')).toBeNull()
    expect(screen.queryByLabelText('URL')).toBeNull()
    expect(screen.getByText(/Paused and team-only/)).toBeTruthy()
    fill('Friendly name', 'Support')
    fireEvent.submit(container.querySelector('form')!)
    expect(createMutate.mock.calls[0][0].monitor).toMatchObject({
      checkType: 'manual',
      visibility: 'everyone',
    })
  })
  it('shows impact and the posting window alongside the audience when shared', () => {
    const { container } = renderForm()
    toggleSharing()
    const card = container.querySelector('[data-status-page-card]')!
    expect(card.textContent).toContain('When down, show as')
    expect(card.textContent).toContain('After a review window')
    expect(card.textContent).toContain('post after 10 min and email subscribers')
    expect(screen.queryByText('Segments')).toBeNull()
    expect(screen.queryByLabelText('Name on status page')).toBeNull()
  })
  it('reveals an invalid HTTP request, focuses the problem and refuses to probe or save', () => {
    const { container } = renderForm()
    fill('URL', 'https://example.com')
    const check = container.querySelector('[data-check-card]')!
    expect(check.textContent).toContain('HTTP request')
    expect(check.textContent).not.toContain('no headers')
    clickButton(/HTTP request/)
    fill('Expected codes', 'oops')
    clickButton(/HTTP request/)
    expect(screen.queryByLabelText('Expected codes')).toBeNull()
    clickButton('Test now')
    expect(testMutate).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByLabelText('Expected codes'))
    fireEvent.submit(container.querySelector('form')!)
    expect(createMutate).not.toHaveBeenCalled()
    fill('Expected codes', '200')
    expect(screen.getByLabelText('Expected codes')).toBeTruthy()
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

  it('preserves the POST method even for an explicitly empty API request body', () => {
    const original = {
      id: 'm',
      checkType: 'http',
      name: 'Health',
      visibility: 'hidden',
      segmentIds: [],
      checkConfig: { url: 'https://example.com', method: 'POST', body: '', secretHeaderNames: [] },
    } as unknown as StatusComponentAdmin
    renderForm(health(), original)
    clickButton(/HTTP request/)
    expect(screen.getByRole('combobox', { name: 'Method' })).toBeDisabled()
    clickButton('Test now')
    expect(testMutate.mock.calls[0][0]).toMatchObject({ method: 'POST', body: '' })
  })

  it('keeps an alias and custom window while sharing is temporarily off', () => {
    renderForm()
    toggleSharing()
    clickButton('Use a different public name')
    fill('Name on status page', 'Store')
    fill('Minutes before it posts', '15')
    toggleSharing()
    expect(screen.getByText('No public service or subscriber emails.')).toBeTruthy()
    expect(screen.queryByLabelText('Name on status page')).toBeNull()
    expect(screen.queryByLabelText('Minutes before it posts')).toBeNull()
    toggleSharing()
    expect(screen.getByLabelText('Name on status page')).toHaveProperty('value', 'Store')
    expect(screen.getByLabelText('Minutes before it posts')).toHaveProperty('value', '15')
  })
  it('preserves a hidden segment list when the viewer cannot list segments', () => {
    const original = {
      id: 'm',
      checkType: 'manual',
      name: 'Orders',
      visibility: 'hidden',
      segmentIds: ['kept'],
      showUptime: true,
    } as unknown as StatusComponentAdmin
    const { container } = renderForm(health(), original)
    toggleSharing()
    expect(screen.getByText(/Existing restrictions are kept/)).toBeTruthy()
    fireEvent.submit(container.querySelector('form')!)
    expect(updateMutate.mock.calls[0][0]).toMatchObject({
      segmentIds: ['kept'],
      monitor: { visibility: 'segments' },
    })
  })
  it('puts freshness with publication and surfaces an invalid nested webhook mapping', () => {
    const { container } = renderForm()
    fireEvent.click(tile(container, 'inbound'))
    expect(screen.queryByText('Alert freshness')).toBeNull()
    toggleSharing()
    fill('Minutes before it posts', '60')
    expect(screen.getByText('Alert freshness')).toBeTruthy()
    expect(screen.getByText(/Another Down alert/)).toBeTruthy()
    clickButton(/JSON fields/)
    fill('Friendly name', 'Payments')
    fill('State field', 'data..state')
    clickButton(/JSON fields/)
    fireEvent.submit(container.querySelector('form')!)
    expect(createMutate).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(screen.getByLabelText('State field'))
  })

  it('shows the checked monitors left on the plan', () => {
    renderForm(health({ maxMonitors: 10, usedMonitors: 7 }))
    expect(screen.getByText('3 checked monitors left of 10 on your plan.')).toBeTruthy()
  })

  it('names the plan with checked monitors and starts on Manual when the plan has none', () => {
    const { container } = renderForm(
      health({ maxMonitors: 0 }, { planName: 'Pro', canUpgrade: true })
    )
    expect(tile(container, 'http')).toBeNull()
    expect(screen.getByText('You set the status')).toBeTruthy()
    expect(screen.getByText(/Checked monitors come with the Pro plan\./)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Upgrade' })).toBeTruthy()
  })

  it('shows no count on a plan without a limit', () => {
    const { container } = renderForm()
    expect(container.querySelector('[data-plan-line]')).toBeNull()
  })

  it('links recipients until split, and shows certificate reminders only for TLS', () => {
    const { container } = renderForm()
    clickButton(/Team alerts/)
    expect(screen.getByText('Down alerts')).toBeTruthy()
    expect(screen.queryByText('Up alerts')).toBeNull()
    expect(screen.queryByText('Certificate expiry warning')).toBeNull()
    fill('URL', 'http://example.com')
    expect(screen.queryByText('Certificate expiry warning')).toBeNull()
    fill('URL', 'https://example.com')
    expect(screen.getByText('Certificate expiry warning')).toBeTruthy()
    fireEvent.click(screen.getByRole('checkbox', { name: 'Same recipients for recovery' }))
    expect(screen.getByText('Up alerts')).toBeTruthy()
    fireEvent.click(tile(container, 'heartbeat'))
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
    expect(screen.getByText(/Down alerts → Ada/)).toBeTruthy()
    clickButton(/Team alerts/)
    expect(screen.getByText('Up alerts')).toBeTruthy()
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
      clickButton(/Checked from/)
      expect(screen.getByText('Down when 2 of 3 locations fail')).toBeTruthy()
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
      clickButton(/Checked from/)
      expect(box(container, 'Netherlands').getAttribute('aria-checked')).toBe('true')
      expect(box(container, 'Virginia').getAttribute('aria-checked')).toBe('true')
      expect(box(container, 'Singapore').getAttribute('aria-checked')).toBe('false')
      expect(box(container, 'Singapore').getAttribute('data-disabled')).not.toBeNull()
      expect(screen.getByText('Your plan checks each monitor from up to 2 locations.')).toBeTruthy()
      fill('URL', 'https://example.org/health')
      clickButton('Create monitor')
      expect(createMutate.mock.calls[0][0].monitor).not.toHaveProperty('checkSources')
    })

    it('keeps automatic locations on a rename, even when the plan caps the selection', () => {
      const original = {
        id: 'status_comp_api',
        name: 'API',
        checkType: 'http',
        checkConfig: { url: 'https://example.org' },
        intervalSeconds: 60,
        escalationMinutes: 10,
        checkSources: null,
        downQuorum: null,
        visibility: 'hidden',
        segmentIds: [],
      } as unknown as StatusComponentAdmin
      const { container } = renderForm(withLocations([NL, VA, SG], 2), original)
      fill('Friendly name', 'Checkout')
      clickButton('Save changes')
      expect(updateMutate.mock.calls[0][0].monitor).not.toHaveProperty('checkSources')
      clickButton(/Checked from/)
      fireEvent.click(box(container, 'Virginia'))
      clickButton('Save changes')
      expect(updateMutate.mock.calls[1][0].monitor.checkSources).toEqual(['builtin'])
    })
  })
})
