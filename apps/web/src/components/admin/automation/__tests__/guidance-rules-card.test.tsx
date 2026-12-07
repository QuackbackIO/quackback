// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { DragEndEvent } from '@dnd-kit/core'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const rules = [
  {
    id: 'assistant_guidance_1',
    name: 'Refund policy',
    appliesWhen: 'When a customer asks for a refund',
    instruction: 'Explain the 30-day policy.',
    agent: 'agent',
    availability: { agent: true, copilot: true },
    enabled: true,
    priority: 0,
    createdById: null,
    createdAt: new Date('2026-07-01'),
    updatedAt: new Date('2026-07-01'),
  },
  {
    id: 'assistant_guidance_2',
    name: 'Always be clear',
    appliesWhen: null,
    instruction: 'State the next step.',
    agent: 'agent',
    availability: { agent: true, copilot: false },
    enabled: false,
    priority: 1,
    createdById: null,
    createdAt: new Date('2026-07-02'),
    updatedAt: new Date('2026-07-02'),
  },
  {
    // A legacy Home chat rule: on neither assistant, never listed here.
    id: 'assistant_guidance_home',
    name: 'Home chat rule',
    appliesWhen: null,
    instruction: 'Workspace only.',
    agent: 'workspace',
    availability: { agent: false, copilot: false },
    enabled: true,
    priority: 3,
    createdById: null,
    createdAt: new Date('2026-07-04'),
    updatedAt: new Date('2026-07-04'),
  },
  {
    id: 'assistant_guidance_3',
    name: 'Copilot only note',
    appliesWhen: null,
    instruction: 'Summarize for the teammate.',
    agent: 'copilot',
    availability: { agent: false, copilot: true },
    enabled: true,
    priority: 2,
    createdById: null,
    createdAt: new Date('2026-07-03'),
    updatedAt: new Date('2026-07-03'),
  },
]
let guidanceCharBudget = 4000
const permissions = vi.hoisted(() => ({ held: new Set<string>() }))
vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => permissions.held.has(key),
}))
const BOTH_PERMISSIONS = ['ai.customer.manage', 'ai.teammate.manage']
const createGuidanceRule = vi.fn()
const updateGuidanceRule = vi.fn()
const reorderGuidanceRules = vi.fn()
const deleteGuidanceRule = vi.fn()

// Drag gestures need layout, which happy-dom lacks: capture the drag-end handler
// the card gives the DndContext and call it with a real event shape.
const dnd = vi.hoisted(() => ({ onDragEnd: null as ((event: DragEndEvent) => void) | null }))
vi.mock('@dnd-kit/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@dnd-kit/core')>()
  return {
    ...actual,
    DndContext: (props: { onDragEnd?: (event: DragEndEvent) => void; children: never }) => {
      dnd.onDragEnd = props.onDragEnd ?? null
      return <actual.DndContext {...props} />
    },
  }
})

vi.mock('@/lib/server/functions/assistant-guidance', () => ({
  listGuidanceRulesFn: vi.fn(async () => ({ rules, charBudget: guidanceCharBudget })),
  createGuidanceRuleFn: (input: { data: unknown }) => createGuidanceRule(input),
  updateGuidanceRuleFn: (input: { data: unknown }) => updateGuidanceRule(input),
  deleteGuidanceRuleFn: (input: { data: unknown }) => deleteGuidanceRule(input),
  reorderGuidanceRulesFn: (input: { data: unknown }) => reorderGuidanceRules(input),
  listAssistantToolsFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/assistant-guidance-stats', () => ({
  getGuidanceRuleStatsFn: vi.fn(async () => ({
    assistant_guidance_1: { applied: 12, lastAppliedAt: new Date('2026-07-10T10:00:00Z') },
    assistant_guidance_2: { applied: 1, lastAppliedAt: new Date('2026-07-11T10:00:00Z') },
  })),
}))

import { GuidanceRulesCard, guidanceRuleMatchesQuery } from '../guidance-rules-card'

afterEach(() => {
  cleanup()
  guidanceCharBudget = 4000
  createGuidanceRule.mockReset()
  updateGuidanceRule.mockReset()
  reorderGuidanceRules.mockReset()
  deleteGuidanceRule.mockReset()
  dnd.onDragEnd = null
})

function renderCard(held: string[] = BOTH_PERMISSIONS, locale = 'en') {
  permissions.held = new Set(held)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <IntlProvider locale={locale} messages={{}} onError={() => {}}>
      <QueryClientProvider client={queryClient}>
        <GuidanceRulesCard />
      </QueryClientProvider>
    </IntlProvider>
  )
}

describe('guidanceRuleMatchesQuery', () => {
  const rule = {
    name: 'Refund policy',
    appliesWhen: 'When cancelling',
    instruction: 'Explain 30 days',
  } as never
  it('searches name, condition, and instruction', () => {
    expect(guidanceRuleMatchesQuery(rule, 'refund')).toBe(true)
    expect(guidanceRuleMatchesQuery(rule, 'cancelling')).toBe(true)
    expect(guidanceRuleMatchesQuery(rule, '30 days')).toBe(true)
    expect(guidanceRuleMatchesQuery(rule, 'billing owner')).toBe(false)
  })
})

describe('GuidanceRulesCard', () => {
  it('shows conditional versus always-on guidance and honest application stats', async () => {
    renderCard()
    expect(await screen.findByRole('heading', { name: 'Guidance' })).toBeInTheDocument()
    expect(await screen.findByText('Refund policy')).toBeInTheDocument()
    expect(screen.getByText('Conditional')).toBeInTheDocument()
    expect(screen.getAllByText('Always on')).toHaveLength(2)
    expect(screen.getByText('Applied 12 times')).toBeInTheDocument()
    expect(screen.queryByText(/resolved/i)).not.toBeInTheDocument()
  })

  it('shows one shared list, marking only rules limited to one assistant', async () => {
    renderCard()
    expect(await screen.findByText('Refund policy')).toBeInTheDocument()
    expect(screen.getByText('Always be clear')).toBeInTheDocument()
    expect(screen.getByText('Copilot only note')).toBeInTheDocument()
    expect(screen.queryByText('Home chat rule')).not.toBeInTheDocument()
    expect(screen.getAllByText('Agent only')).toHaveLength(1)
    expect(screen.getAllByText('Copilot only')).toHaveLength(1)
  })

  it('the enable switch sends only the switch, never the cached availability', async () => {
    updateGuidanceRule.mockResolvedValue(null)
    const user = userEvent.setup()
    renderCard()
    await screen.findByText('Refund policy')
    await user.click(screen.getByRole('switch', { name: 'Enable Refund policy' }))
    await waitFor(() => expect(updateGuidanceRule).toHaveBeenCalledTimes(1))
    expect(updateGuidanceRule.mock.calls[0][0].data).toEqual({
      id: 'assistant_guidance_1',
      enabled: false,
    })
  })

  it('editing the wording leaves availability out; changing the assistants sends it', async () => {
    updateGuidanceRule.mockResolvedValue(null)
    const user = userEvent.setup()
    renderCard()
    await screen.findByText('Refund policy')
    await user.click(screen.getByRole('button', { name: 'Actions for Refund policy' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    fireEvent.change(await screen.findByLabelText('Name this guidance'), {
      target: { value: 'Refunds' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(updateGuidanceRule).toHaveBeenCalledTimes(1))
    expect(updateGuidanceRule.mock.calls[0][0].data).not.toHaveProperty('availability')
    expect(updateGuidanceRule.mock.calls[0][0].data.name).toBe('Refunds')

    await user.click(screen.getByRole('button', { name: 'Actions for Refund policy' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    await user.click(await screen.findByRole('switch', { name: 'Agent' }))
    fireEvent.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(updateGuidanceRule).toHaveBeenCalledTimes(2))
    expect(updateGuidanceRule.mock.calls[1][0].data.availability).toEqual({
      agent: false,
      copilot: true,
    })
  })

  it('a Copilot-only manager sees every rule but can change only Copilot-only ones', async () => {
    const user = userEvent.setup()
    renderCard(['ai.teammate.manage'])
    await screen.findByText('Refund policy')
    expect(screen.getByRole('switch', { name: 'Enable Refund policy' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Enable Always be clear' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Enable Copilot only note' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Actions for Refund policy' }))
    expect(await screen.findByRole('menuitem', { name: 'Edit' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument()
    await user.keyboard('{Escape}')

    // The list holds Agent rules, so its order is not theirs to change.
    dnd.onDragEnd?.({
      active: { id: 'assistant_guidance_3' },
      over: { id: 'assistant_guidance_1' },
    } as DragEndEvent)
    expect(reorderGuidanceRules).not.toHaveBeenCalled()
  })

  it('keeps row actions in a menu and filters V2 fields', async () => {
    renderCard()
    await screen.findByText('Refund policy')
    // No always-visible icon buttons: edit and delete live in the row menu.
    expect(screen.queryByRole('button', { name: 'Edit Refund policy' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete Refund policy' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Move Refund policy/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Actions for Refund policy' })).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText('Search guidance…'), {
      target: { value: 'next step' },
    })
    expect(screen.getByText('Always be clear')).toBeInTheDocument()
    expect(screen.queryByText('Refund policy')).not.toBeInTheDocument()
  })

  it('edits and deletes from the row menu, deleting only after a confirm', async () => {
    deleteGuidanceRule.mockResolvedValue(undefined)
    const user = userEvent.setup()
    renderCard()
    await screen.findByText('Refund policy')
    await user.click(screen.getByRole('button', { name: 'Actions for Refund policy' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Delete' }))
    expect(await screen.findByText('Delete guidance?')).toBeInTheDocument()
    expect(deleteGuidanceRule).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Delete guidance' }))
    await waitFor(() => expect(deleteGuidanceRule).toHaveBeenCalledTimes(1))
    expect(deleteGuidanceRule.mock.calls[0][0].data).toEqual({ id: 'assistant_guidance_1' })
    await waitFor(() => expect(screen.queryByText('Refund policy')).not.toBeInTheDocument())
  })

  it('reorders the shared list by drag and saves the new order', async () => {
    reorderGuidanceRules.mockResolvedValue(undefined)
    renderCard()
    await screen.findByText('Refund policy')
    dnd.onDragEnd?.({
      active: { id: 'assistant_guidance_2' },
      over: { id: 'assistant_guidance_1' },
    } as DragEndEvent)
    await waitFor(() => expect(reorderGuidanceRules).toHaveBeenCalledTimes(1))
    expect(reorderGuidanceRules.mock.calls[0][0].data).toEqual({
      ids: ['assistant_guidance_2', 'assistant_guidance_1', 'assistant_guidance_3'],
    })
    const names = screen
      .getAllByText(/^(Refund policy|Always be clear)$/)
      .map((node) => node.textContent)
    expect(names).toEqual(['Always be clear', 'Refund policy'])
  })

  it('does not reorder while a search is active', async () => {
    renderCard()
    await screen.findByText('Refund policy')
    fireEvent.change(screen.getByPlaceholderText('Search guidance…'), { target: { value: 'e' } })
    dnd.onDragEnd?.({
      active: { id: 'assistant_guidance_2' },
      over: { id: 'assistant_guidance_1' },
    } as DragEndEvent)
    expect(reorderGuidanceRules).not.toHaveBeenCalled()
  })

  it('pluralises the applied count and formats the budget with the locale', async () => {
    renderCard()
    await screen.findByText('Refund policy')
    expect(screen.getByText('Applied 12 times')).toBeInTheDocument()
    expect(screen.getByText('Applied 1 time')).toBeInTheDocument()
    // Per assistant, as at runtime: Copilot carries 26 + 27 enabled characters.
    expect(screen.getByText('53 of 4,000 characters across enabled guidance')).toBeInTheDocument()
  })

  it('writes the dialog counters and budget in the page language', async () => {
    renderCard(BOTH_PERMISSIONS, 'de')
    fireEvent.click(await screen.findByRole('button', { name: 'New guidance' }))
    expect(document.getElementById('guidance-instruction-count')).toHaveTextContent('0 / 1.000')
    // The card footer and the dialog both show the budget line.
    expect(screen.getAllByText(/of 4\.000 characters/)).toHaveLength(2)
    expect(screen.queryByText(/4000/)).not.toBeInTheDocument()
  })

  it('new guidance goes to both assistants for a holder of both, and can be limited', async () => {
    createGuidanceRule.mockResolvedValue({
      ...rules[0],
      id: 'assistant_guidance_new',
      availability: { agent: false, copilot: true },
    })
    const user = userEvent.setup()
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: 'New guidance' }))

    const agentSwitch = screen.getByRole('switch', { name: 'Agent' })
    const copilotSwitch = screen.getByRole('switch', { name: 'Copilot' })
    expect(agentSwitch).toBeChecked()
    expect(copilotSwitch).toBeChecked()

    fireEvent.change(screen.getByLabelText('Name this guidance'), {
      target: { value: 'Escalations' },
    })
    fireEvent.change(screen.getByLabelText('What should Quackback AI do?'), {
      target: { value: 'Loop in a human.' },
    })
    await user.click(agentSwitch)
    fireEvent.click(screen.getByRole('button', { name: 'Create guidance' }))

    await vi.waitFor(() => expect(createGuidanceRule).toHaveBeenCalledTimes(1))
    expect(createGuidanceRule.mock.calls[0][0].data.availability).toEqual({
      agent: false,
      copilot: true,
    })
  })

  it('a one-permission manager starts new guidance on their side, the other switch locked', async () => {
    renderCard(['ai.teammate.manage'])
    fireEvent.click(await screen.findByRole('button', { name: 'New guidance' }))
    const agentSwitch = screen.getByRole('switch', { name: 'Agent' })
    expect(agentSwitch).not.toBeChecked()
    expect(agentSwitch).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Copilot' })).toBeChecked()
    expect(screen.getByRole('switch', { name: 'Copilot' })).toBeEnabled()
  })

  it('refuses guidance on neither assistant', async () => {
    const user = userEvent.setup()
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: 'New guidance' }))
    fireEvent.change(screen.getByLabelText('Name this guidance'), { target: { value: 'X' } })
    fireEvent.change(screen.getByLabelText('What should Quackback AI do?'), {
      target: { value: 'Y.' },
    })
    await user.click(screen.getByRole('switch', { name: 'Agent' }))
    await user.click(screen.getByRole('switch', { name: 'Copilot' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create guidance' }))
    expect(await screen.findByText('Turn on Agent, Copilot or both.')).toBeInTheDocument()
    expect(createGuidanceRule).not.toHaveBeenCalled()
  })

  it('an Agent rule the viewer cannot manage opens read-only', async () => {
    const user = userEvent.setup()
    renderCard(['ai.teammate.manage'])
    await screen.findByText('Refund policy')
    await user.click(screen.getByRole('button', { name: 'Actions for Refund policy' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    expect(await screen.findByRole('button', { name: 'Save changes' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Agent' })).toBeDisabled()
    expect(screen.getByRole('switch', { name: 'Copilot' })).toBeDisabled()
  })

  it('uses list ordering and prevents enabled guidance from exceeding the budget', async () => {
    guidanceCharBudget = 30
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: 'New guidance' }))

    fireEvent.change(screen.getByLabelText('Name this guidance'), {
      target: { value: 'Shipping' },
    })
    fireEvent.change(screen.getByLabelText('What should Quackback AI do?'), {
      target: { value: 'Answer.' },
    })

    expect(screen.queryByLabelText('Priority')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Create guidance' }))
    expect(
      await screen.findByText(
        'Shorten or disable guidance before saving to stay within the budget.'
      )
    ).toBeInTheDocument()
    expect(createGuidanceRule).not.toHaveBeenCalled()
  })
})
