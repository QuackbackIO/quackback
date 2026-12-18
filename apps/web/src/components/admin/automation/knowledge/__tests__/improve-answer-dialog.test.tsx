// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const state = vi.hoisted(() => ({ snippets: [] as unknown[], held: new Set<string>() }))
const createSnippet = vi.fn()
const updateSnippet = vi.fn()
const navigate = vi.fn()
const toastSuccess = vi.fn()

vi.mock('@/lib/client/hooks/use-permission', () => ({
  usePermission: (key: string) => state.held.has(key),
}))
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }))
vi.mock('sonner', () => ({ toast: { success: (...args: unknown[]) => toastSuccess(...args) } }))
vi.mock('@/lib/server/functions/assistant-snippets', () => ({
  listSnippetsFn: async () => state.snippets,
  createSnippetFn: (input: unknown) => createSnippet(input),
  updateSnippetFn: (input: unknown) => updateSnippet(input),
}))
vi.mock('@/lib/server/functions/assistant-documents', () => ({ listAssistantDocumentsFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-web-sources', () => ({ listWebsitesFn: vi.fn() }))

import ImproveAnswerDialog from '../improve-answer-dialog'

const CUSTOMER = 'ai.customer.manage'
const TEAMMATE = 'ai.teammate.manage'

function snippet(over: Record<string, unknown> = {}) {
  return {
    id: 'assistant_snippet_9',
    title: 'Refund window',
    content: 'Refunds within 30 days.',
    availability: { agent: true, copilot: false },
    enabled: true,
    createdById: null,
    createdAt: new Date('2026-11-01'),
    updatedAt: new Date('2026-11-01'),
    ...over,
  }
}

const seed = {
  question: 'How long do refunds take?',
  answer: 'Refunds take 5 days.',
  snippetId: null as string | null,
}

function renderDialog(over: Partial<typeof seed> = {}, onClose = vi.fn()) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale="en">
        <ImproveAnswerDialog seed={{ ...seed, ...over }} onClose={onClose} />
      </IntlProvider>
    </QueryClientProvider>
  )
  return onClose
}

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label)
const sw = (name: string) => screen.getByRole('switch', { name })

beforeEach(() => {
  state.held = new Set([CUSTOMER, TEAMMATE])
  state.snippets = []
  createSnippet.mockResolvedValue({ id: 'assistant_snippet_new' })
  updateSnippet.mockResolvedValue({ id: 'assistant_snippet_9' })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('ImproveAnswerDialog', () => {
  it('starts a new Q&A from the question and the reply, with the Agent on', async () => {
    const onClose = renderDialog()
    expect(screen.getByRole('heading', { name: 'Improve answer' })).toBeTruthy()
    expect(field('Question').value).toBe('How long do refunds take?')
    expect(field('Answer').value).toBe('Refunds take 5 days.')
    expect(sw('Agent').getAttribute('aria-checked')).toBe('true')

    await userEvent.clear(field('Answer'))
    await userEvent.type(field('Answer'), 'Refunds take 10 days.')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(createSnippet).toHaveBeenCalledTimes(1))
    expect(createSnippet).toHaveBeenCalledWith({
      data: {
        title: 'How long do refunds take?',
        content: 'Refunds take 10 days.',
        availability: { agent: true, copilot: true },
      },
    })
    expect(updateSnippet).not.toHaveBeenCalled()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(toastSuccess).toHaveBeenCalledWith('Q&A saved', expect.anything())
    const { action } = toastSuccess.mock.calls[0][1] as { action: { onClick: () => void } }
    action.onClick()
    expect(navigate).toHaveBeenCalledWith({ to: '/admin/settings/ai/training', hash: 'qa' })
  })

  it('clips a long question to the server limit', () => {
    renderDialog({ question: 'q'.repeat(300) })
    expect(field('Question').value).toHaveLength(120)
  })

  it('offers to update the Q&A the reply cited, prefilled from it', async () => {
    state.snippets = [snippet()]
    renderDialog({ snippetId: 'assistant_snippet_9' })
    await screen.findByRole('heading', { name: 'Update Q&A' })
    expect(field('Question').value).toBe('Refund window')
    expect(field('Answer').value).toBe('Refunds within 30 days.')

    await userEvent.clear(field('Answer'))
    await userEvent.type(field('Answer'), 'Refunds within 60 days.')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(updateSnippet).toHaveBeenCalledTimes(1))
    expect(updateSnippet).toHaveBeenCalledWith({
      data: {
        id: 'assistant_snippet_9',
        title: 'Refund window',
        content: 'Refunds within 60 days.',
      },
    })
    expect(createSnippet).not.toHaveBeenCalled()
  })

  it('Create new instead switches to a new Q&A from the reply', async () => {
    state.snippets = [snippet()]
    renderDialog({ snippetId: 'assistant_snippet_9' })
    await userEvent.click(await screen.findByRole('button', { name: 'Create new instead' }))
    expect(screen.getByRole('heading', { name: 'Improve answer' })).toBeTruthy()
    expect(field('Question').value).toBe('How long do refunds take?')
    expect(field('Answer').value).toBe('Refunds take 5 days.')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(createSnippet).toHaveBeenCalledTimes(1))
    expect(updateSnippet).not.toHaveBeenCalled()
  })

  it('creates new when the cited Q&A is gone', async () => {
    state.snippets = [snippet({ id: 'assistant_snippet_other' })]
    renderDialog({ snippetId: 'assistant_snippet_9' })
    await screen.findByRole('heading', { name: 'Improve answer' })
    expect(screen.queryByRole('button', { name: 'Create new instead' })).toBeNull()
  })

  it('a Copilot-only manager cannot update an Agent Q&A, nor turn the Agent on', async () => {
    state.held = new Set([TEAMMATE])
    state.snippets = [snippet()]
    renderDialog({ snippetId: 'assistant_snippet_9' })
    await screen.findByRole('heading', { name: 'Improve answer' })
    expect(sw('Agent').getAttribute('aria-checked')).toBe('false')
    expect(sw('Agent').hasAttribute('disabled')).toBe(true)
    expect(sw('Copilot').getAttribute('aria-checked')).toBe('true')
  })
})
