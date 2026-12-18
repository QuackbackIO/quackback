// @vitest-environment happy-dom
/**
 * The version history's summary labels a workflow's name with the word for a
 * thing's name. Russian and Ukrainian use a different word for a person's
 * name (the agent identity card), so the label must not borrow that key.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ru from '@/locales/ru.json'
import uk from '@/locales/uk.json'
import { VersionHistorySheet } from '../version-history-sheet'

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
    queryFn: async () => [
      {
        id: 'version_1',
        workflowId: 'workflow_1',
        name: 'Route billing questions',
        triggerType: 'conversation_created',
        nodeCount: 3,
        edgeCount: 2,
        createdBy: null,
        createdByName: null,
        createdAt: '2026-11-01T10:00:00.000Z',
      },
    ],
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
