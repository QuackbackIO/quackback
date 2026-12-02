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
  GuidanceRulesCard: ({ agent }: { agent: string }) => <p>{`${agent} guidance card`}</p>,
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
  it('shows each assistant its own guidance, under its name', () => {
    renderPage(['ai.customer.manage', 'ai.teammate.manage'])
    expect(screen.getByRole('region', { name: 'Agent' })).toHaveTextContent('agent guidance card')
    expect(screen.getByRole('region', { name: 'Copilot' })).toHaveTextContent(
      'copilot guidance card'
    )
  })

  it("shows a Copilot-only manager only Copilot's guidance", () => {
    renderPage(['ai.teammate.manage'])
    expect(screen.getByText('copilot guidance card')).toBeInTheDocument()
    expect(screen.queryByText('agent guidance card')).toBeNull()
  })

  it("shows an Agent-only manager only the Agent's guidance", () => {
    renderPage(['ai.customer.manage'])
    expect(screen.getByText('agent guidance card')).toBeInTheDocument()
    expect(screen.queryByText('copilot guidance card')).toBeNull()
  })
})
