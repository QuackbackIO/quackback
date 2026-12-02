// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const hoisted = vi.hoisted(() => ({
  flags: {} as Record<string, boolean>,
  canManage: true,
  permissions: new Set<string>(['ai.customer.manage', 'ai.teammate.manage']),
  updateFlags: vi.fn(),
  invalidate: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useSearch: () => ({}),
    useNavigate: () => vi.fn(),
  }),
  redirect: vi.fn(),
  useRouter: () => ({ invalidate: hoisted.invalidate }),
  useBlocker: () => ({ status: 'idle', reset: vi.fn(), proceed: vi.fn() }),
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ isPending: false, isError: false }),
  useMutation: (options: { mutationFn: () => Promise<unknown>; onSuccess?: () => void }) => ({
    mutateAsync: vi.fn(),
    mutate: () => void options.mutationFn().then(() => options.onSuccess?.()),
    isPending: false,
  }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  queryOptions: (options: unknown) => options,
}))
vi.mock('@/lib/server/functions/feature-flags', () => ({
  updateFeatureFlagsFn: hoisted.updateFlags,
}))
vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useHasPermission: () => hoisted.canManage,
  useCloudEnabled: () => false,
  useWorkspaceSettings: () => ({
    featureFlags: hoisted.flags,
    publicWidgetConfig: { messenger: { assistant: { enabled: true, respond: true } } },
  }),
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => hoisted.permissions.has(key),
}))
vi.mock('@/components/admin/settings/settings-page', () => ({
  SettingsPage: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}))
vi.mock('@/components/admin/automation/additional-instructions-card', () => ({
  AdditionalInstructionsCard: () => <p>Writing guidelines card</p>,
}))
vi.mock('@/components/admin/automation/assistant-identity-card', () => ({
  AssistantIdentityCard: () => <p>Identity card</p>,
}))
vi.mock('@/components/admin/automation/assistant-basics-card', () => ({
  AssistantVoiceCard: () => <p>Response style card</p>,
}))
vi.mock('@/components/admin/automation/assistant-form', () => ({
  AssistantDirtyStateProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
  useAssistantDirtyState: () => ({ dirtyTabs: new Set(), hasUnsavedChanges: false }),
  isAssistantFieldManaged: () => false,
  ManagedSettingHint: () => null,
}))
vi.mock('@/lib/client/mutations/assistant', () => ({
  useUpdateWidgetAssistantDeployment: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateAssistantCopilotCapabilities: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateAssistantHandoff: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))

const { Route } = await import('../settings.ai_.setup')
const SetupPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component

function renderPage(
  flags: Record<string, boolean>,
  canManage = true,
  permissions: string[] = ['ai.customer.manage', 'ai.teammate.manage']
) {
  hoisted.flags = flags
  hoisted.canManage = canManage
  hoisted.permissions = new Set(permissions)
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <SetupPage />
    </IntlProvider>
  )
}

/** The Agent row's text: its label and the status line under it. */
const agentRow = () => screen.getByText('Agent in Messenger').closest('[data-slot="setting-row"]')!

afterEach(cleanup)

describe('Setup: where it works', () => {
  it('shows the Agent in Messenger and Copilot in the inbox, then the Agent settings', () => {
    renderPage({ supportInbox: true })
    expect(screen.getByRole('heading', { name: 'Where it works' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Agent in Messenger' })).toBeChecked()
    expect(screen.getByText('Copilot in the inbox')).toBeInTheDocument()
    // The handoff row sits between the Agent and Copilot rows.
    const rows = Array.from(document.querySelectorAll('[data-slot="setting-row"]')).map(
      (row) => row.textContent ?? ''
    )
    const at = (label: string) => rows.findIndex((text) => text.includes(label))
    expect(at('Hand off to a teammate')).toBe(at('Agent in Messenger') + 1)
    expect(at('Copilot in the inbox')).toBe(at('Hand off to a teammate') + 1)
    expect(
      screen.getByText('When a customer asks for a person. Off means the Agent never hands off.')
    ).toBeInTheDocument()
    expect(screen.getByText('Identity card')).toBeInTheDocument()
    expect(screen.getByText('Response style card')).toBeInTheDocument()
    expect(screen.getByText('Writing guidelines card')).toBeInTheDocument()
  })

  it('shows a Copilot-only manager the Copilot row and none of the Agent settings', () => {
    renderPage({ supportInbox: true }, true, ['ai.teammate.manage'])
    expect(screen.getByText('Copilot in the inbox')).toBeInTheDocument()
    expect(screen.queryByText('Agent in Messenger')).toBeNull()
    expect(screen.queryByText('Hand off to a teammate')).toBeNull()
    expect(screen.queryByRole('switch', { name: 'Agent in Messenger' })).toBeNull()
    expect(screen.queryByText('Identity card')).toBeNull()
    expect(screen.queryByText('Response style card')).toBeNull()
    expect(screen.queryByText('Writing guidelines card')).toBeNull()
  })

  it('shows an Agent-only manager no Copilot row', () => {
    renderPage({ supportInbox: true }, true, ['ai.customer.manage'])
    expect(screen.getByRole('switch', { name: 'Agent in Messenger' })).toBeInTheDocument()
    expect(screen.getByText('Hand off to a teammate')).toBeInTheDocument()
    expect(screen.queryByText('Copilot in the inbox')).toBeNull()
    expect(screen.getByText('Identity card')).toBeInTheDocument()
  })
})

describe('Setup without the Support inbox', () => {
  it('asks to turn on Support when neither the inbox nor tickets is on', () => {
    renderPage({ supportInbox: false, supportTickets: false })
    expect(agentRow()).toHaveTextContent(/Turn on Support/)
    expect(screen.getByRole('link', { name: 'Open product settings' })).toBeInTheDocument()
    expect(screen.queryByRole('switch', { name: 'Agent in Messenger' })).toBeNull()
  })

  it('tells a tickets-only workspace that Messenger replies need the Support inbox', () => {
    renderPage({ supportInbox: false, supportTickets: true })
    expect(agentRow()).toHaveTextContent(/need the Support inbox/)
    expect(agentRow()).not.toHaveTextContent('Replying in Messenger')
    expect(screen.queryByRole('switch', { name: 'Agent in Messenger' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Turn on inbox' })).toBeInTheDocument()
  })

  it('lets a tickets-only admin turn the inbox on from the page', async () => {
    hoisted.updateFlags.mockResolvedValue({})
    renderPage({ supportInbox: false, supportTickets: true })
    expect(screen.queryByRole('link', { name: 'Open product settings' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Turn on inbox' }))
    expect(hoisted.updateFlags).toHaveBeenCalledWith({ data: { supportInbox: true } })
    await waitFor(() => expect(hoisted.invalidate).toHaveBeenCalled())
  })

  it('shows a tickets-only viewer without settings.manage no action', () => {
    renderPage({ supportInbox: false, supportTickets: true }, false)
    expect(screen.queryByRole('button', { name: 'Turn on inbox' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Open product settings' })).toBeNull()
    expect(agentRow()).toHaveTextContent('Messenger replies need the Support inbox.')
  })

  it('shows the live line and the switch once the inbox is on', () => {
    renderPage({ supportInbox: true, supportTickets: false })
    expect(agentRow()).toHaveTextContent('Replying in Messenger')
    expect(screen.getByRole('switch', { name: 'Agent in Messenger' })).toBeInTheDocument()
  })

  it('offers the General link only to someone who can open General', () => {
    renderPage({ supportInbox: false, supportTickets: false }, false)
    expect(screen.queryByRole('link', { name: 'Open product settings' })).toBeNull()
    expect(agentRow()).toHaveTextContent(/Turn on Support/)
  })
})
