// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { renderInEnglish as render } from '@/test/english-intl'
import {
  directoryFilters,
  type DirectoryFilters,
  IntegrationDirectoryProvider,
} from '../directory-state'
import { useState, type ReactElement, type ReactNode } from 'react'
import type { IntegrationCatalogEntry } from '@/lib/shared/integration-types'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    preload: _preload,
    ...rest
  }: {
    to: string
    children: ReactNode
    preload?: boolean
  }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}))
const held = vi.hoisted(() => ({ manage: true }))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: () => held.manage,
}))
vi.mock('../platform-credentials-dialog', () => ({
  PlatformCredentialsDialog: ({ integrationName }: { integrationName: string }) => (
    <p>Credentials for {integrationName}</p>
  ),
}))

const { IntegrationList, IntegrationSearch } = await import('../integration-list')

function TestDirectory({ children }: { children: ReactNode }) {
  const [filters, setFilters] = useState<DirectoryFilters>({})
  return (
    <IntegrationDirectoryProvider filters={filters} onChange={setFilters}>
      {children}
    </IntegrationDirectoryProvider>
  )
}

function renderInEnglish(ui: ReactElement) {
  return render(
    <TestDirectory>
      <IntegrationSearch />
      {ui}
    </TestDirectory>
  )
}

afterEach(() => {
  cleanup()
  held.manage = true
})

function entry(over: Partial<IntegrationCatalogEntry>): IntegrationCatalogEntry {
  return {
    id: 'slack',
    name: 'Slack',
    description: 'Post notifications to a channel.',
    category: 'notifications',
    iconBg: 'bg-purple-600',
    settingsPath: '/admin/settings/integrations/slack',
    available: true,
    configurable: false,
    ...over,
  }
}

const catalog = [
  entry({}),
  entry({ id: 'linear', name: 'Linear', category: 'issue_tracking', settingsPath: '/x/linear' }),
  entry({
    id: 'jira',
    name: 'Jira',
    category: 'issue_tracking',
    available: false,
    configurable: true,
    settingsPath: '/x/jira',
  }),
]

describe('IntegrationList', () => {
  it('keeps valid filter parameters and ignores unrelated or invalid URL state', () => {
    expect(
      directoryFilters({ appSearch: 'tasks', appCategory: 'issue_tracking', tab: 'history' })
    ).toEqual({ appSearch: 'tasks', appCategory: 'issue_tracking' })
    expect(directoryFilters({ appCategory: 'constructor', appSearch: ['x'] })).toEqual({})
  })

  it('groups by installation first, then category, keeping catalogue order within a category', () => {
    const apps = [
      entry({ id: 'make', name: 'Make', category: 'automation' }),
      ...catalog,
      entry({ id: 'ntfy', name: 'ntfy' }),
    ]
    renderInEnglish(
      <IntegrationList
        catalog={apps}
        integrations={[
          { id: 'linear', status: 'active' },
          { id: 'make', status: 'active' },
        ]}
      />
    )
    expect(
      screen
        .getAllByRole('region')
        .map((group) =>
          Array.from(
            group.querySelectorAll<HTMLElement>('[data-integration]'),
            (tile) => tile.dataset.integration
          )
        )
    ).toEqual([
      ['linear', 'make'],
      ['slack', 'ntfy', 'jira'],
    ])
  })

  it('shows installed apps first and explains enabled routing without revealing destinations', () => {
    renderInEnglish(
      <IntegrationList
        catalog={catalog}
        integrations={[
          {
            id: 'slack',
            status: 'active',
            summary: { hasDestination: true, hasParent: false, eventCount: 3, channelCount: 2 },
          },
          {
            id: 'linear',
            status: 'active',
            summary: { hasDestination: false, hasParent: false, eventCount: 0, channelCount: 0 },
          },
        ]}
      />
    )
    const [installed, available] = screen.getAllByRole('region')
    expect(installed).toHaveAccessibleName('Installed')
    expect(within(installed).getByText('Events 3 · Channels 2')).toBeVisible()
    expect(within(installed).getByText('Select a team')).toBeVisible()
    expect(available).toHaveAccessibleName('Available')
    expect(within(available).getByRole('button', { name: /Jira/ })).toBeVisible()
  })

  it('filters installed and available apps together and recovers from an empty combination', async () => {
    renderInEnglish(
      <IntegrationList catalog={catalog} integrations={[{ id: 'linear', status: 'paused' }]} />
    )
    const search = screen.getByRole('searchbox', { name: 'Search apps or areas' })
    fireEvent.change(search, { target: { value: 'feedback' } })
    expect(screen.getByRole('button', { name: 'All 3' })).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Work tracking 2' }))
    fireEvent.change(search, { target: { value: 'slack' } })
    expect(await screen.findByRole('button', { name: 'Clear filters' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Notifications 1' })).toBeVisible()
    expect(screen.queryByRole('region')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(search).toHaveValue('')
    expect(screen.getByRole('button', { name: 'All 3' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getAllByRole('region')).toHaveLength(2)
  })

  it('restores the search, category, viewport and focused link after returning from an app', async () => {
    function Page({ detail = false }: { detail?: boolean }) {
      return (
        <TestDirectory>
          <div data-slot="scroll-area-viewport" data-testid="viewport">
            {detail ? (
              <p>Detail</p>
            ) : (
              <>
                <IntegrationSearch />
                <IntegrationList catalog={catalog} integrations={[]} />
              </>
            )}
          </div>
        </TestDirectory>
      )
    }
    const { rerender } = render(<Page />)
    fireEvent.click(screen.getByRole('button', { name: 'Work tracking 2' }))
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'linear' } })
    await screen.findByRole('button', { name: 'Work tracking 1' })
    screen.getByTestId('viewport').scrollTop = 220
    const link = screen.getByRole('link', { name: /Linear/ })
    link.addEventListener('click', (e) => e.preventDefault())
    fireEvent.click(link)
    rerender(<Page detail />)
    expect(screen.getByTestId('viewport').scrollTop).toBe(0)
    rerender(<Page />)
    expect(screen.getByRole('searchbox')).toHaveValue('linear')
    expect(screen.getByRole('button', { name: 'Work tracking 1' })).toHaveAttribute(
      'aria-pressed',
      'true'
    )
    await vi.waitFor(() => expect(screen.getByRole('link', { name: /Linear/ })).toHaveFocus())
    expect(screen.getByTestId('viewport').scrollTop).toBe(220)
  })

  it('filters with a chip row of sentence-case categories instead of a sidebar', () => {
    renderInEnglish(<IntegrationList catalog={catalog} integrations={[]} />)
    const chips = screen.getByRole('group', { name: 'Categories' })
    expect(within(chips).getByRole('button', { name: 'All 3' })).toBeInTheDocument()
    fireEvent.click(within(chips).getByRole('button', { name: 'Work tracking 2' }))
    expect(screen.queryByText('Slack')).toBeNull()
    expect(screen.getByText('Linear')).toBeInTheDocument()
    expect(screen.getByText('Jira')).toBeInTheDocument()
  })

  it('never labels a tile "Not configured" and opens credentials for an unconfigured one', async () => {
    renderInEnglish(<IntegrationList catalog={catalog} integrations={[]} />)
    expect(screen.queryByText('Not configured')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Jira/ }))
    expect(await screen.findByText('Credentials for Jira')).toBeInTheDocument()
  })

  it('keeps a managed app navigable and a coming-soon app inert', () => {
    renderInEnglish(
      <IntegrationList
        catalog={[
          entry({ available: false, managed: true, configurable: true }),
          entry({ id: 'future', name: 'Future', available: false }),
        ]}
        integrations={[]}
      />
    )
    expect(screen.getByRole('link', { name: /Slack/ })).toHaveAttribute(
      'href',
      '/admin/settings/integrations/slack'
    )
    expect(screen.getByText('Coming soon')).toBeVisible()
    expect(screen.queryByRole('button', { name: /Future/ })).toBeNull()
    expect(screen.queryByRole('link', { name: /Future/ })).toBeNull()
  })

  it('badges only a connected integration, as Connected', () => {
    renderInEnglish(
      <IntegrationList catalog={catalog} integrations={[{ id: 'linear', status: 'active' }]} />
    )
    expect(screen.getAllByText('Connected')).toHaveLength(1)
    expect(screen.queryByText('Enabled')).toBeNull()
  })

  it('badges a paused integration Off and a failing one Error', () => {
    renderInEnglish(
      <IntegrationList
        catalog={catalog}
        integrations={[
          { id: 'linear', status: 'paused' },
          { id: 'slack', status: 'error' },
        ]}
      />
    )
    expect(screen.getByText('Off')).toBeInTheDocument()
    expect(screen.getByText('Error')).toBeInTheDocument()
  })

  it('shows integration.view alone each tile and its status, with nothing to open', () => {
    // An integration's page and its credentials need integration.manage.
    held.manage = false
    renderInEnglish(
      <IntegrationList catalog={catalog} integrations={[{ id: 'linear', status: 'active' }]} />
    )
    expect(screen.getByText('Slack')).toBeInTheDocument()
    expect(screen.getByText('Connected')).toBeInTheDocument()
    expect(screen.queryAllByRole('link')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: /Jira/ })).toBeNull()
  })

  it('uses one tile style: no dashed borders', () => {
    const { container } = renderInEnglish(<IntegrationList catalog={catalog} integrations={[]} />)
    expect(container.innerHTML).not.toContain('border-dashed')
  })
})
