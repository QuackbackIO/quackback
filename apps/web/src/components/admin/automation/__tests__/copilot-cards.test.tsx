// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createAutosaveMutationCache } from '@/lib/client/autosave'
import { IntlProvider } from 'react-intl'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('sonner', () => ({ toast: { error: toastError } }))

// The viewer's permissions: every one unless a test narrows them.
const held = vi.hoisted(() => ({ permissions: null as Set<string> | null }))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => held.permissions === null || held.permissions.has(key),
}))

const updateCopilotKnowledge = vi.fn()
const updateAgentKnowledge = vi.fn()
const updateCopilotCapabilities = vi.fn()

const config = {
  version: 3 as const,
  identity: { name: 'Quinn', avatarUrl: null },
  agents: {
    agent: {
      voice: {
        tone: 'balanced' as const,
        responseLength: 'balanced' as const,
        additionalInstructions: '',
      },
      knowledge: { helpCenter: true, posts: false, changelog: false, status: false },
    },
    copilot: {
      capabilities: { qa: true },
      knowledge: {
        helpCenter: true,
        posts: true,
        pastConversations: true,
        internalNotes: true,
        tickets: true,
        changelog: true,
        status: true,
      },
    },
  },
}

vi.mock('@/lib/server/functions/assistant-settings', () => ({
  getAssistantSettingsFn: vi.fn(async () => ({ config, revision: 4, managedFieldPaths: [] })),
  updateAssistantIdentityFn: vi.fn(),
  updateAssistantVoiceFn: vi.fn(),
  updateAssistantAgentKnowledgeFn: (input: { data: unknown }) => {
    updateAgentKnowledge(input)
    return { config, revision: 5 }
  },
  updateAssistantCopilotKnowledgeFn: (input: { data: unknown }) => {
    updateCopilotKnowledge(input)
    return { config, revision: 5 }
  },
  updateAssistantCopilotCapabilitiesFn: (input: { data: unknown }) => {
    updateCopilotCapabilities(input)
    return { config, revision: 5 }
  },
  updateWidgetAssistantDeploymentFn: vi.fn(),
}))

import { getAssistantSettingsFn } from '@/lib/server/functions/assistant-settings'
import { KNOWLEDGE_SOURCE_ORDER, KnowledgeSourcesCard } from '../assistant-knowledge-card'
import {
  ASSISTANT_AGENT_KNOWLEDGE_SOURCES,
  ASSISTANT_COPILOT_KNOWLEDGE_SOURCES,
} from '@/lib/shared/assistant/config'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { CopilotPauseControl, useCopilotStatusLine } from '../copilot-deployment-card'

afterEach(() => {
  cleanup()
  held.permissions = null
  updateCopilotKnowledge.mockReset()
  updateAgentKnowledge.mockReset()
  updateCopilotCapabilities.mockReset()
  toastError.mockReset()
  vi.mocked(getAssistantSettingsFn).mockClear()
  vi.mocked(getAssistantSettingsFn).mockImplementation(
    async () => ({ config, revision: 4, managedFieldPaths: [] }) as never
  )
})

function renderWithProviders(node: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
    mutationCache: createAutosaveMutationCache(),
  })
  return render(
    <IntlProvider locale="en" messages={{}} onError={() => {}}>
      <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>
    </IntlProvider>
  )
}

const sourceRows = () =>
  Array.from(document.querySelectorAll('tr[data-source]')).map((row) =>
    row.getAttribute('data-source')
  )

describe('KnowledgeSourcesCard', () => {
  it('lists every source once, both assistants first and the team-only ones last', async () => {
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    expect(sourceRows()).toEqual([...KNOWLEDGE_SOURCE_ORDER])
    // Every source either assistant reads has a row, and no other.
    expect([...KNOWLEDGE_SOURCE_ORDER].sort()).toEqual(
      [
        ...new Set([...ASSISTANT_AGENT_KNOWLEDGE_SOURCES, ...ASSISTANT_COPILOT_KNOWLEDGE_SOURCES]),
      ].sort()
    )
    // Status is a live lookup, not an index; indexed sources carry no badge.
    expect(screen.getAllByText('Live lookup')).toHaveLength(1)
  })

  it('describes its conversation sources without any Home wording', async () => {
    renderWithProviders(<KnowledgeSourcesCard />)
    expect(await screen.findByText('Earlier conversations with the same customer.')).toBeTruthy()
    expect(
      screen.getByText('Private teammate notes on the conversation. Never used in drafts.')
    ).toBeTruthy()
    expect(screen.getByText('Public boards for the Agent; all boards for Copilot.')).toBeTruthy()
    expect(screen.queryByText(/Home/)).toBeNull()
  })

  it('offers the Agent only the sources it reads, and a dash for the team-only ones', async () => {
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    for (const source of [
      'Help center',
      'Feedback posts',
      'Changelog',
      'Documents',
      'System status',
    ]) {
      expect(screen.getByRole('switch', { name: `Agent uses ${source}` })).toBeInTheDocument()
    }
    for (const source of ['Past conversations', 'Internal notes', 'Tickets']) {
      expect(screen.queryByRole('switch', { name: `Agent uses ${source}` })).toBeNull()
      const row = screen.getByText(source).closest('tr')!
      expect(within(row).getAllByRole('switch')).toHaveLength(1)
      expect(row.querySelector('[data-not-offered]')).not.toBeNull()
    }
    expect(screen.getAllByRole('switch', { name: /^Copilot uses / })).toHaveLength(8)
  })

  it('shows each column as saved', async () => {
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    expect(screen.getByRole('switch', { name: 'Agent uses Help center' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Agent uses Feedback posts' })).not.toBeChecked()
    expect(screen.getByRole('switch', { name: 'Copilot uses Feedback posts' })).toBeChecked()
  })

  it('saves an Agent toggle against the Agent knowledge, and Copilot is untouched', async () => {
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    fireEvent.click(screen.getByRole('switch', { name: 'Agent uses Help center' }))
    await waitFor(() => expect(updateAgentKnowledge).toHaveBeenCalledTimes(1))
    expect(updateAgentKnowledge.mock.calls[0][0].data).toEqual({
      expectedRevision: 4,
      knowledge: { ...config.agents.agent.knowledge, helpCenter: false },
    })
    expect(updateCopilotKnowledge).not.toHaveBeenCalled()
  })

  it('saves a Copilot toggle against the Copilot knowledge, and the Agent is untouched', async () => {
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    fireEvent.click(screen.getByRole('switch', { name: 'Copilot uses Tickets' }))
    await waitFor(() => expect(updateCopilotKnowledge).toHaveBeenCalledTimes(1))
    expect(updateCopilotKnowledge.mock.calls[0][0].data.knowledge).toEqual({
      ...config.agents.copilot.knowledge,
      tickets: false,
    })
    expect(updateAgentKnowledge).not.toHaveBeenCalled()
  })

  it('puts a failed toggle back and shows the one autosave toast', async () => {
    updateCopilotKnowledge.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    fireEvent.click(screen.getByRole('switch', { name: 'Copilot uses Tickets' }))
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(toastError).toHaveBeenCalledWith("Couldn't save. Try again.")
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Copilot uses Tickets' })).toBeChecked()
    )
  })

  it('refreshes the settings after a revision conflict so a retry can succeed', async () => {
    updateCopilotKnowledge.mockImplementationOnce(() => {
      throw Object.assign(new Error('changed in another session'), { statusCode: 409 })
    })
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    const loads = vi.mocked(getAssistantSettingsFn).mock.calls.length
    fireEvent.click(screen.getByRole('switch', { name: 'Copilot uses Tickets' }))
    await waitFor(() =>
      expect(vi.mocked(getAssistantSettingsFn).mock.calls.length).toBeGreaterThan(loads)
    )
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: 'Copilot uses Tickets' })).toBeChecked()
    )
  })

  it('lets a Copilot-only manager change only the Copilot column', async () => {
    held.permissions = new Set([PERMISSIONS.AI_TEAMMATE_MANAGE])
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    for (const agentSwitch of screen.getAllByRole('switch', { name: /^Agent uses / })) {
      expect(agentSwitch).toBeDisabled()
      fireEvent.click(agentSwitch)
    }
    expect(updateAgentKnowledge).not.toHaveBeenCalled()
    for (const copilotSwitch of screen.getAllByRole('switch', { name: /^Copilot uses / })) {
      expect(copilotSwitch).toBeEnabled()
    }
  })

  it('lets an Agent-only manager change only the Agent column', async () => {
    held.permissions = new Set([PERMISSIONS.AI_CUSTOMER_MANAGE])
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    for (const copilotSwitch of screen.getAllByRole('switch', { name: /^Copilot uses / })) {
      expect(copilotSwitch).toBeDisabled()
    }
    for (const agentSwitch of screen.getAllByRole('switch', { name: /^Agent uses / })) {
      expect(agentSwitch).toBeEnabled()
    }
  })

  it('locks a source the deployment manages, in that column only', async () => {
    vi.mocked(getAssistantSettingsFn).mockImplementation(
      async () =>
        ({
          config,
          revision: 4,
          managedFieldPaths: ['assistant.agents.agent.knowledge.helpCenter'],
        }) as never
    )
    renderWithProviders(<KnowledgeSourcesCard />)
    await screen.findByText('Tickets')
    expect(screen.getByRole('switch', { name: 'Agent uses Help center' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Copilot uses Help center' })).toBeEnabled()
    expect(
      screen.getByText('This setting is managed by your deployment configuration.')
    ).toBeInTheDocument()
  })
})

function CopilotHeader({ available }: { available?: boolean }) {
  // `available` is omitted to read it from the settings, as the route does.
  const line = useCopilotStatusLine(available)
  return (
    <>
      <label htmlFor="copilot-switch">Copilot in the inbox</label>
      <p data-testid="line">{line}</p>
      <CopilotPauseControl id="copilot-switch" available={available} />
    </>
  )
}

describe('Copilot pause control', () => {
  it('is a switch that is on, with a quiet status line, while on', async () => {
    renderWithProviders(<CopilotHeader available />)
    expect(await screen.findByRole('switch', { name: 'Copilot in the inbox' })).toBeChecked()
    expect(screen.getByTestId('line')).toHaveTextContent('Available to teammates in the inbox')
  })

  it('pauses after confirming by turning the Q&A capability off', async () => {
    renderWithProviders(<CopilotHeader available />)
    fireEvent.click(await screen.findByRole('switch', { name: 'Copilot in the inbox' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(updateCopilotCapabilities).not.toHaveBeenCalled()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pause Copilot' }))
    await waitFor(() => expect(updateCopilotCapabilities).toHaveBeenCalledTimes(1))
    expect(updateCopilotCapabilities.mock.calls[0][0].data).toEqual({
      expectedRevision: 4,
      capabilities: { qa: false },
    })
  })

  it('shows the one autosave toast on failure and keeps the dialog open', async () => {
    updateCopilotCapabilities.mockImplementationOnce(() => {
      throw new Error('boom')
    })
    renderWithProviders(<CopilotHeader available />)
    fireEvent.click(await screen.findByRole('switch', { name: 'Copilot in the inbox' }))
    const dialog = await screen.findByRole('alertdialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Pause Copilot' }))
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))
    expect(toastError).toHaveBeenCalledWith("Couldn't save. Try again.")
    expect(screen.getByRole('alertdialog')).toBeInTheDocument()
  })

  it('hides the control when no AI model is configured', async () => {
    renderWithProviders(<CopilotHeader available={false} />)
    expect(await screen.findByTestId('line')).toHaveTextContent(/Configure an AI model/)
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })

  it('reads availability from the settings when the page does not pass it', async () => {
    vi.mocked(getAssistantSettingsFn).mockResolvedValue({
      config,
      revision: 4,
      managedFieldPaths: [],
      aiAvailable: false,
    } as never)
    renderWithProviders(<CopilotHeader />)
    await waitFor(() =>
      expect(screen.getByTestId('line')).toHaveTextContent(/Configure an AI model/)
    )
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
  })

  it('offers the control when the settings report a configured model', async () => {
    vi.mocked(getAssistantSettingsFn).mockResolvedValue({
      config,
      revision: 4,
      managedFieldPaths: [],
      aiAvailable: true,
    } as never)
    renderWithProviders(<CopilotHeader />)
    expect(await screen.findByRole('switch', { name: 'Copilot in the inbox' })).toBeChecked()
    expect(screen.getByTestId('line')).toHaveTextContent('Available to teammates in the inbox')
  })
})
