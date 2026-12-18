// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, fireEvent } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

const mockMutate = vi.fn()

vi.mock('@/lib/client/mutations', () => ({
  useUpdateIntegration: () => ({
    mutate: mockMutate,
    isPending: false,
    isError: false,
    error: null,
  }),
}))

vi.mock('@/integrations/monday/server/functions', () => ({
  fetchMondayBoardsFn: vi.fn().mockResolvedValue([{ id: '1234567890', name: 'Roadmap' }]),
}))

vi.mock('@/components/admin/settings/integrations/on-delete-config', () => ({
  OnDeleteConfig: () => null,
}))

// Replace the Radix Select with a native <select> so we can fire change events.
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    disabled,
    children,
  }: {
    value: string
    onValueChange: (v: string) => void
    disabled?: boolean
    children: React.ReactNode
  }) => (
    <select
      data-testid="board-select"
      value={value}
      disabled={disabled}
      onChange={(e) => onValueChange(e.target.value)}
    >
      {children}
    </select>
  ),
  SelectTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}))

import { MondayConfig } from '@/integrations/monday/ui/monday-config'

describe('<MondayConfig> board selection', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('saves the chosen board as both boardId and channelId', async () => {
    renderInEnglish(
      <MondayConfig
        integrationId="integration_1"
        initialConfig={{}}
        initialEventMappings={[]}
        enabled
      />
    )

    await screen.findByText('Roadmap')

    fireEvent.change(screen.getByTestId('board-select'), { target: { value: '1234567890' } })

    expect(mockMutate).toHaveBeenCalledWith({
      id: 'integration_1',
      config: { boardId: '1234567890', channelId: '1234567890' },
    })
  })
})

describe('<MondayConfig> in German', () => {
  it('words the panel in the teammate language, with the board name as written', async () => {
    const { render } = await import('@testing-library/react')
    const { IntlProvider } = await import('react-intl')
    const de = (await import('@/locales/de.json')).default
    render(
      <IntlProvider locale="de" messages={de}>
        <MondayConfig
          integrationId="integration_1"
          initialConfig={{}}
          initialEventMappings={[]}
          enabled
        />
      </IntlProvider>
    )

    await screen.findByText('Roadmap')
    expect(screen.getByText('Integration aktiviert')).toBeInTheDocument()
    expect(screen.getByText('Monday.com-Board')).toBeInTheDocument()
    expect(screen.getByText('Element automatisch erstellen')).toBeInTheDocument()
    expect(screen.queryByText('Integration enabled')).toBeNull()
    expect(screen.queryByText('Events')).toBeNull()
  })
})
