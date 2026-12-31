// @vitest-environment happy-dom
/**
 * The version history's summary labels a workflow's name with the word for a
 * thing's name. Russian and Ukrainian use a different word for a person's
 * name (the agent identity card), so the label must not borrow that key.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { toast } from 'sonner'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { restoreWorkflowVersionFn } from '@/lib/server/functions/workflows'
import { ValidationError } from '@/lib/shared/errors'
import ru from '@/locales/ru.json'
import uk from '@/locales/uk.json'
import { VersionHistorySheet } from '../version-history-sheet'

vi.mock('sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@/lib/server/functions/workflows', () => ({
  restoreWorkflowVersionFn: vi.fn(),
}))
vi.mock('@/lib/client/queries/workflows', () => ({
  workflowKeys: {
    all: () => ['workflows'],
    detail: (id: string) => ['workflows', id],
    versions: (id: string) => ['workflows', id, 'versions'],
  },
  workflowVersionsQuery: (id: string | null) => ({
    queryKey: ['workflows', id, 'versions'],
    enabled: id !== null,
    queryFn: async () =>
      [
        { id: 'version_2', name: 'Route billing questions', createdAt: '2026-11-02T10:00:00.000Z' },
        { id: 'version_1', name: 'Incomplete routing', createdAt: '2026-11-01T10:00:00.000Z' },
      ].map((version) => ({
        ...version,
        workflowId: 'workflow_1',
        triggerType: 'conversation_created',
        nodeCount: 3,
        edgeCount: 2,
        createdBy: null,
        createdByName: null,
      })),
  }),
}))

afterEach(cleanup)

function renderSheet(locale: string, messages: Record<string, string>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <IntlProvider locale={locale} defaultLocale="en" messages={messages} onError={() => {}}>
        <VersionHistorySheet workflowId="workflow_1" open onOpenChange={() => {}} dirty={false} />
      </IntlProvider>
    </QueryClientProvider>
  )
}

describe('VersionHistorySheet summary', () => {
  it.each([
    ['ru', ru as Record<string, string>, 'Название', 'Имя'],
    ['uk', uk as Record<string, string>, 'Назва', 'Ім’я'],
  ])(
    'labels the workflow name as a thing’s name in %s',
    async (locale, messages, thing, person) => {
      renderSheet(locale, messages)
      const label = await screen.findByText(thing, { selector: 'dt' })
      expect(label).toBeTruthy()
      expect(screen.queryByText(person, { selector: 'dt' })).toBeNull()
    }
  )
})

it('shows the reason an older version cannot replace a live workflow', async () => {
  const reason = 'Choose a team for each assignment.'
  vi.mocked(restoreWorkflowVersionFn).mockRejectedValueOnce(
    new ValidationError('WORKFLOW_SETUP_REQUIRED', reason)
  )
  renderSheet('en', {})
  fireEvent.click(await screen.findByRole('button', { name: /Incomplete routing/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Restore this version' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Restore' }))
  await waitFor(() => expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(reason))
  expect(toast.success).not.toHaveBeenCalled()
  expect(screen.getByText('Incomplete routing', { selector: 'dd' })).toBeTruthy()
})
