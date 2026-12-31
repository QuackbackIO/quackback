// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

function snippet(over: Record<string, unknown>) {
  return {
    id: 'assistant_snippet_1',
    title: 'Can I get a refund after 30 days?',
    content: 'Refunds are available within 30 days.',
    audience: 'public',
    availableToAgent: true,
    availableToCopilot: true,
    availability: { agent: true, copilot: true },
    enabled: true,
    createdById: null,
    createdAt: new Date('2026-11-01'),
    updatedAt: new Date('2026-11-01'),
    ...over,
  }
}

const state = vi.hoisted(() => ({ snippets: [] as unknown[], held: new Set<string>() }))
const createSnippet = vi.fn()
const updateSnippet = vi.fn()
const deleteSnippet = vi.fn()

vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => state.held.has(key),
}))
vi.mock('@/lib/server/functions/assistant-snippets', () => ({
  listSnippetsFn: async () => state.snippets,
  createSnippetFn: (input: unknown) => createSnippet(input),
  updateSnippetFn: (input: unknown) => updateSnippet(input),
  deleteSnippetFn: (input: unknown) => deleteSnippet(input),
}))
vi.mock('@/lib/server/functions/assistant-documents', () => ({ listAssistantDocumentsFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-web-sources', () => ({ listWebsitesFn: vi.fn() }))

import { SnippetsView } from '../snippets-view'
import { useTrainingSectionHead } from '../../training-sections'

function SnippetsViewInPage() {
  return <SnippetsView head={useTrainingSectionHead('qa')} />
}

function renderView() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en">
        <SnippetsViewInPage />
      </IntlProvider>
    </QueryClientProvider>
  )
}

beforeEach(() => {
  state.held = new Set(['ai.customer.manage', 'ai.teammate.manage'])
  state.snippets = []
})
afterEach(() => {
  cleanup()
  createSnippet.mockReset()
  updateSnippet.mockReset()
  deleteSnippet.mockReset()
})

describe('SnippetsView', () => {
  it('lists snippets with a chip only on a limited one', async () => {
    state.snippets = [
      snippet({ id: 's1', title: 'Which regions do you host data in?' }),
      snippet({
        id: 's2',
        title: 'Discount for nonprofits',
        availability: { agent: false, copilot: true },
      }),
    ]
    renderView()
    await screen.findByText('Which regions do you host data in?')
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="knowledge-row"]')]
    expect(within(rows[0]).queryByText(/only/)).toBeNull()
    expect(within(rows[1]).getByText('Copilot only')).toBeTruthy()
  })

  it('is the Q&A section of Training, anchored at #qa', async () => {
    renderView()
    const heading = await screen.findByRole('heading', { name: 'Q&A' })
    expect(heading.closest('section')?.id).toBe('qa')
  })

  it('shows an empty state; the section button adds one', async () => {
    renderView()
    expect(await screen.findByText('No Q&A yet')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: 'New Q&A' }))
    expect(await screen.findByRole('dialog')).toBeTruthy()
  })

  it('creates a Q&A from the section button with the question, answer and who uses it', async () => {
    state.snippets = [snippet({})]
    createSnippet.mockResolvedValue({})
    renderView()
    await screen.findByText('Can I get a refund after 30 days?')
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'New Q&A' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('New Q&A')).toBeTruthy()
    await userEvent.type(within(dialog).getByLabelText('Question'), 'Do you offer SSO?')
    await userEvent.type(within(dialog).getByLabelText('Answer'), 'Yes, on the Business plan.')
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Agent' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(createSnippet).toHaveBeenCalledWith({
        data: {
          title: 'Do you offer SSO?',
          content: 'Yes, on the Business plan.',
          availability: { agent: false, copilot: true },
        },
      })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('edits a snippet in the same dialog and deletes one after confirming', async () => {
    state.snippets = [snippet({})]
    updateSnippet.mockResolvedValue({})
    deleteSnippet.mockResolvedValue({ id: 'assistant_snippet_1' })
    renderView()
    await userEvent.click(await screen.findByText('Can I get a refund after 30 days?'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Edit Q&A')).toBeTruthy()
    const answer = within(dialog).getByLabelText('Answer')
    await userEvent.clear(answer)
    await userEvent.type(answer, 'Within 30 days only.')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(updateSnippet).toHaveBeenCalledWith({
        data: {
          id: 'assistant_snippet_1',
          title: 'Can I get a refund after 30 days?',
          content: 'Within 30 days only.',
        },
      })
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(
      screen.getByRole('button', { name: 'Actions for Can I get a refund after 30 days?' })
    )
    await userEvent.click(within(await screen.findByRole('menu')).getByText('Delete'))
    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() =>
      expect(deleteSnippet).toHaveBeenCalledWith({ data: { id: 'assistant_snippet_1' } })
    )
  })

  it('sends who uses a snippet on edit only when the switches changed', async () => {
    state.snippets = [snippet({})]
    updateSnippet.mockResolvedValue({})
    renderView()
    await userEvent.click(await screen.findByText('Can I get a refund after 30 days?'))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('switch', { name: 'Agent' }))
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(updateSnippet).toHaveBeenCalledWith({
        data: {
          id: 'assistant_snippet_1',
          title: 'Can I get a refund after 30 days?',
          content: 'Refunds are available within 30 days.',
          availability: { agent: false, copilot: true },
        },
      })
    )
  })

  it('shows a Q&A turned off through the API as Not used, and saving turns it on with the switches', async () => {
    state.snippets = [snippet({ enabled: false })]
    updateSnippet.mockResolvedValue({})
    renderView()
    const row = (await screen.findByText('Can I get a refund after 30 days?')).closest<HTMLElement>(
      '[data-slot="knowledge-row"]'
    )!
    expect(within(row).getByText('Not used')).toBeTruthy()
    await userEvent.click(within(row).getByText('Can I get a refund after 30 days?'))
    const dialog = await screen.findByRole('dialog')
    const agent = within(dialog).getByRole('switch', { name: 'Agent' })
    expect(agent.getAttribute('aria-checked')).toBe('false')
    await userEvent.click(agent)
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(updateSnippet).toHaveBeenCalledWith({
        data: {
          id: 'assistant_snippet_1',
          title: 'Can I get a refund after 30 days?',
          content: 'Refunds are available within 30 days.',
          availability: { agent: true, copilot: false },
          enabled: true,
        },
      })
    )
  })

  it('opens a snippet the Agent uses read-only for a Copilot-only manager', async () => {
    state.held = new Set(['ai.teammate.manage'])
    state.snippets = [snippet({})]
    renderView()
    await screen.findByText('Can I get a refund after 30 days?')
    await userEvent.click(
      screen.getByRole('button', { name: 'Actions for Can I get a refund after 30 days?' })
    )
    const menu = await screen.findByRole('menu')
    expect(within(menu).queryByText('Delete')).toBeNull()
    await userEvent.click(within(menu).getByText('Edit'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByLabelText('Question')).toHaveProperty('disabled', true)
    expect(within(dialog).getByRole('switch', { name: 'Agent' })).toHaveProperty('disabled', true)
    expect(within(dialog).getByRole('switch', { name: 'Copilot' })).toHaveProperty('disabled', true)
    expect(within(dialog).queryByRole('button', { name: 'Save' })).toBeNull()
  })

  it('starts a Copilot-only manager’s new snippet on Copilot, with the Agent locked off', async () => {
    state.held = new Set(['ai.teammate.manage'])
    renderView()
    await userEvent.click(await screen.findByRole('button', { name: 'New Q&A' }))
    const dialog = await screen.findByRole('dialog')
    const agent = within(dialog).getByRole('switch', { name: 'Agent' })
    expect(agent).toHaveProperty('disabled', true)
    expect(agent.getAttribute('aria-checked')).toBe('false')
    expect(
      within(dialog).getByRole('switch', { name: 'Copilot' }).getAttribute('aria-checked')
    ).toBe('true')
  })
})
