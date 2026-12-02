// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const hoisted = vi.hoisted(() => ({ permissions: new Set<string>() }))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
  useBlocker: () => ({ status: 'idle', reset: vi.fn(), proceed: vi.fn() }),
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ isPending: false, isError: false }),
  queryOptions: (options: unknown) => options,
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => hoisted.permissions.has(key),
}))
vi.mock('@/components/admin/settings/settings-page', () => ({
  SettingsPage: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/components/admin/automation/guidance-rules-card', () => ({
  GuidanceRulesCard: () => <p>shared guidance card</p>,
}))

const { Route } = await import('../settings.ai_.guidance')
const GuidancePage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component

function renderPage(permissions: string[]) {
  hoisted.permissions = new Set(permissions)
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <GuidancePage />
    </IntlProvider>
  )
}

afterEach(cleanup)

describe('Guidance tab', () => {
  it.each([
    [['ai.customer.manage', 'ai.teammate.manage']],
    [['ai.teammate.manage']],
    [['ai.customer.manage']],
  ])('shows one shared list to any AI manager (%o)', (permissions) => {
    renderPage(permissions)
    expect(screen.getAllByText('shared guidance card')).toHaveLength(1)
  })
})
