// @vitest-environment happy-dom
/**
 * The Help search placeholder: an admin override replaces the translated
 * default for every visitor; blank keeps the default, with the Ask-AI wording
 * while Ask AI is available.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

const askAi = vi.hoisted(() => ({ available: false }))

vi.mock('../widget-auth-provider', () => ({ useWidgetAuth: () => ({ sessionVersion: 0 }) }))
vi.mock('../widget-help-query', () => ({
  widgetHelpCategoriesQuery: () => ({
    queryKey: ['widget', 'help', 'categories'],
    queryFn: async () => [],
  }),
}))
vi.mock('@/lib/client/widget-auth', () => ({ getWidgetAuthHeaders: () => ({}) }))
vi.mock('@/components/help-center/use-kb-search', () => ({
  useKbSearch: () => ({ results: [], isSearching: false }),
}))
vi.mock('@/components/help-center/ask-ai', () => ({
  AskAiAnswerPanel: () => null,
  AskAiRow: () => null,
  HighlightedText: ({ text }: { text: string }) => text,
  useAskAiAvailable: () => askAi.available,
  useAskAiSearchController: () => ({
    askAiState: null,
    selectedIndex: -1,
    hasAskRow: false,
    answerOpen: false,
    askRowOffset: 0,
    triggerAsk: vi.fn(),
    dismissAnswer: vi.fn(),
    handleKeyDown: vi.fn(),
  }),
}))

import { WidgetHelp } from '../widget-help'

function renderHelp(searchPlaceholder?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <IntlProvider locale="en" messages={{}} onError={() => {}}>
        <WidgetHelp searchPlaceholder={searchPlaceholder} />
      </IntlProvider>
    </QueryClientProvider>
  )
}

afterEach(() => {
  cleanup()
  askAi.available = false
})

describe('WidgetHelp search placeholder', () => {
  it('shows the admin placeholder instead of the default', () => {
    askAi.available = true
    renderHelp('Search help…')
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', 'Search help…')
  })

  it('keeps the Ask-AI default when no placeholder is set', () => {
    askAi.available = true
    renderHelp()
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', 'Ask AI or search articles…')
  })

  it('keeps the search default for a blank placeholder', () => {
    renderHelp('   ')
    expect(screen.getByRole('textbox')).toHaveAttribute('placeholder', 'Search help articles...')
  })
})
