// @vitest-environment happy-dom
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { WHO_REPLIES_FIRST } from '@/lib/shared/assistant/who-replies-first'

const hoisted = vi.hoisted(() => ({
  pathname: '/admin/settings/workflows',
  permissions: new Set<string>([
    'ai.customer.manage',
    'office_hours.manage',
    'workflow.manage',
    'routing.manage',
  ]),
}))

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...props }: { to: string; children: ReactNode; className?: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = { settings: { featureFlags: { supportInbox: true } } }
    return opts?.select ? opts.select(context as never) : context
  },
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => string }) =>
    select({ location: { pathname: hoisted.pathname } }),
}))

vi.mock('@/lib/client/hooks/use-permission', async () => {
  const { canOpenSettingsPage } = await vi.importActual<
    typeof import('@/lib/shared/settings-page-access')
  >('@/lib/shared/settings-page-access')
  return {
    usePermission: (key: string) => hoisted.permissions.has(key),
    useCanOpenSettingsPage: (path: Parameters<typeof canOpenSettingsPage>[1]) =>
      canOpenSettingsPage(hoisted.permissions, path),
  }
})

import { WhoRepliesFirstCard } from '../who-replies-first-card'

afterEach(() => {
  cleanup()
  hoisted.pathname = '/admin/settings/workflows'
  hoisted.permissions = new Set([
    'ai.customer.manage',
    'office_hours.manage',
    'workflow.manage',
    'routing.manage',
  ])
})

function renderCard() {
  return render(
    <IntlProvider locale="en" defaultLocale="en" messages={{}}>
      <WhoRepliesFirstCard />
    </IntlProvider>
  )
}

describe('WHO_REPLIES_FIRST', () => {
  it('holds a title and three steps', () => {
    expect(WHO_REPLIES_FIRST.title).toBe('Who replies first')
    expect(WHO_REPLIES_FIRST.steps).toHaveLength(3)
    expect(WHO_REPLIES_FIRST.steps[0]!.defaultMessage).toContain('The AI agent answers instantly')
    expect(WHO_REPLIES_FIRST.steps[1]!.defaultMessage).toContain('{order}')
    expect(WHO_REPLIES_FIRST.orderBelow).toBe('in the order below')
    expect(WHO_REPLIES_FIRST.orderOnWorkflows).toBe('in the order on Workflows')
    expect(WHO_REPLIES_FIRST.steps[2]!.defaultMessage).toContain(
      'the workflow decides the assignment'
    )
  })
})

describe('WhoRepliesFirstCard', () => {
  it('renders the three-step list and permission-aware links', () => {
    renderCard()
    expect(screen.getByText('Who replies first')).toBeTruthy()
    expect(screen.getByText(/The AI agent answers instantly/)).toBeTruthy()
    expect(screen.getByText(/Customer-facing workflows/)).toBeTruthy()
    expect(screen.getByText(/in the order below/)).toBeTruthy()
    expect(screen.getByText(/the workflow decides the assignment/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Manage the agent' })).toHaveAttribute(
      'href',
      '/admin/settings/ai/setup'
    )
    expect(screen.queryByRole('link', { name: 'Manage workflows' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Office hours' })).toHaveAttribute(
      'href',
      '/admin/settings/office-hours'
    )
  })

  it('hides Manage the agent on the agent page and points at Workflows', () => {
    hoisted.pathname = '/admin/settings/ai/setup'
    renderCard()
    expect(screen.queryByRole('link', { name: 'Manage the agent' })).toBeNull()
    expect(screen.getByText(/in the order on Workflows/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Manage workflows' })).toHaveAttribute(
      'href',
      '/admin/settings/workflows'
    )
    expect(screen.getByRole('link', { name: 'Office hours' })).toBeTruthy()
  })

  it('hides Office hours when the admin cannot open that settings page', () => {
    hoisted.permissions = new Set(['ai.customer.manage'])
    renderCard()
    expect(screen.getByRole('link', { name: 'Manage the agent' })).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Office hours' })).toBeNull()
  })
})
