// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'
import { createAutosaveMutationCache } from '@/lib/client/autosave'
import { DEFAULT_ASSISTANT_CONFIG, type AssistantConfig } from '@/lib/shared/assistant/config'
import { PERMISSIONS } from '@/lib/shared/permissions'

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

// The viewer's permissions: every one unless a test narrows them.
const held = vi.hoisted(() => ({ permissions: null as Set<string> | null }))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => held.permissions === null || held.permissions.has(key),
}))

vi.mock('@/lib/client/hooks/use-root-context', () => ({
  useWorkspaceSettings: () => ({ featureFlags: { supportInbox: true }, publicWidgetConfig: {} }),
}))

// The Agent and Copilot rows' own controls are covered by their cards' tests.
vi.mock('../assistant-deployment-card', () => ({
  AgentPauseControl: () => null,
  useAgentStatusLine: () => 'Replying',
}))
vi.mock('../copilot-deployment-card', () => ({
  CopilotPauseControl: () => null,
  useCopilotStatusLine: () => 'Available to teammates in the inbox',
}))

const state = vi.hoisted(() => ({
  config: null as unknown,
  managedFieldPaths: [] as string[],
  updates: [] as unknown[],
}))

vi.mock('@/lib/server/functions/assistant-settings', () => ({
  getAssistantSettingsFn: vi.fn(async () => ({
    config: state.config,
    revision: 4,
    managedFieldPaths: state.managedFieldPaths,
    aiAvailable: true,
  })),
  updateAssistantHandoffFn: vi.fn(async (input: { data: { handoff: boolean } }) => {
    state.updates.push(input.data)
    const config = structuredClone(state.config) as AssistantConfig
    config.agents.agent.handoff = input.data.handoff
    return { config, revision: 5 }
  }),
}))

import { WhereItWorksCard } from '../where-it-works-card'

function configWith(handoff: boolean): AssistantConfig {
  const config = structuredClone(DEFAULT_ASSISTANT_CONFIG)
  config.agents.agent.handoff = handoff
  return config
}

function renderCard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    mutationCache: createAutosaveMutationCache(),
  })
  return render(
    <IntlProvider locale="en" messages={{}} onError={() => {}}>
      <QueryClientProvider client={queryClient}>
        <WhereItWorksCard />
      </QueryClientProvider>
    </IntlProvider>
  )
}

afterEach(() => {
  cleanup()
  held.permissions = null
  state.managedFieldPaths = []
  state.updates = []
})

const rowLabels = () =>
  ['Agent in Messenger', 'Hand off to a teammate', 'Copilot in the inbox'].filter(
    (label) => screen.queryByText(label) !== null
  )

describe('WhereItWorksCard handoff row', () => {
  it('sits between the Agent and Copilot rows with its description', async () => {
    state.config = configWith(true)
    renderCard()

    await screen.findByRole('switch', { name: 'Hand off to a teammate' })
    const text = document.body.textContent ?? ''
    expect(text.indexOf('Agent in Messenger')).toBeLessThan(text.indexOf('Hand off to a teammate'))
    expect(text.indexOf('Hand off to a teammate')).toBeLessThan(
      text.indexOf('Copilot in the inbox')
    )
    expect(
      screen.getByText('When a customer asks for a person. Off means the Agent never hands off.')
    ).toBeTruthy()
  })

  it('shows the saved setting and turns handoff off at the current revision', async () => {
    state.config = configWith(true)
    renderCard()

    const toggle = await screen.findByRole('switch', { name: 'Hand off to a teammate' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle)

    await waitFor(() => expect(state.updates).toEqual([{ expectedRevision: 4, handoff: false }]))
    await waitFor(() =>
      expect(
        screen.getByRole('switch', { name: 'Hand off to a teammate' }).getAttribute('aria-checked')
      ).toBe('false')
    )
  })

  it('shows handoff off when the workspace turned it off', async () => {
    state.config = configWith(false)
    renderCard()

    const toggle = await screen.findByRole('switch', { name: 'Hand off to a teammate' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('shows the managed hint instead of a switch when deployment config manages it', async () => {
    state.config = configWith(true)
    state.managedFieldPaths = ['assistant.agents.agent.handoff']
    renderCard()

    expect(
      await screen.findByText('This setting is managed by your deployment configuration.')
    ).toBeTruthy()
    expect(screen.queryByRole('switch', { name: 'Hand off to a teammate' })).toBeNull()
  })

  it('is hidden from a Copilot-only manager', async () => {
    state.config = configWith(true)
    held.permissions = new Set([PERMISSIONS.AI_TEAMMATE_MANAGE])
    renderCard()

    await screen.findByText('Copilot in the inbox')
    expect(rowLabels()).toEqual(['Copilot in the inbox'])
  })

  it('shows to a customer-Agent manager without the Copilot row', async () => {
    state.config = configWith(true)
    held.permissions = new Set([PERMISSIONS.AI_CUSTOMER_MANAGE])
    renderCard()

    await screen.findByRole('switch', { name: 'Hand off to a teammate' })
    expect(rowLabels()).toEqual(['Agent in Messenger', 'Hand off to a teammate'])
  })
})
