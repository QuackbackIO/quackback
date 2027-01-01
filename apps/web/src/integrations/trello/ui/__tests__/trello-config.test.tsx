// @vitest-environment happy-dom
/**
 * <TrelloConfig> status sync follow-up: the webhook watches one board, so a
 * board change while status sync is on moves the webhook, and a connection
 * left without a webhook asks the admin to finish setup.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

const calls: string[] = []
const updateIntegration = vi.fn()
const enableSync = vi.fn()
const disableSync = vi.fn()

function mutation(fn: (input: unknown) => Promise<unknown>, name: string) {
  return {
    mutate: vi.fn(),
    mutateAsync: async (input: unknown) => {
      calls.push(name)
      return fn(input)
    },
    isPending: false,
    isError: false,
    error: null,
  }
}

vi.mock('@/lib/client/mutations', () => ({
  useUpdateIntegration: () => mutation(updateIntegration, 'update'),
  useEnableStatusSync: () => mutation(enableSync, 'enable'),
  useDisableStatusSync: () => mutation(disableSync, 'disable'),
}))
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string
    onValueChange: (v: string) => void
    children: ReactNode
  }) => (
    <select data-testid="select" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => (
    <option value={value}>{children}</option>
  ),
}))
vi.mock('@/components/admin/settings/integrations/status-sync-config', () => ({
  StatusSyncConfig: () => null,
}))
vi.mock('@/components/admin/settings/integrations/ticket-status-sync-config', () => ({
  TicketStatusSyncConfig: () => null,
}))
vi.mock('@/components/admin/settings/integrations/on-delete-config', () => ({
  OnDeleteConfig: () => null,
}))
vi.mock('@/lib/server/functions/external-statuses', () => ({
  fetchExternalStatusesFn: async () => [],
}))
vi.mock('@/integrations/trello/server/functions', () => ({
  fetchTrelloBoardsFn: async () => [
    { id: 'board-1', name: 'Roadmap' },
    { id: 'board-2', name: 'Bugs' },
  ],
  fetchTrelloListsFn: async () => [],
}))

import { TrelloConfig } from '../trello-config'

function renderConfig(config: Record<string, unknown>) {
  return renderInEnglish(
    <TrelloConfig
      integrationId="int_1"
      initialConfig={{ boardId: 'board-1', ...config }}
      initialEventMappings={[]}
      enabled
    />
  )
}

async function chooseBoard(boardId: string) {
  await screen.findByText('Bugs')
  fireEvent.change(screen.getAllByTestId('select')[0], { target: { value: boardId } })
}

beforeEach(() => {
  calls.length = 0
  updateIntegration.mockReset().mockResolvedValue({ success: true })
  enableSync.mockReset().mockResolvedValue({ success: true })
  disableSync.mockReset().mockResolvedValue({ success: true })
})
afterEach(cleanup)

describe('TrelloConfig status sync', () => {
  it('moves the status sync webhook to a newly chosen board', async () => {
    renderConfig({ statusSyncEnabled: true, externalWebhookId: 'hook-1' })
    await chooseBoard('board-2')
    await waitFor(() => expect(screen.getAllByTestId('select')[0]).toHaveValue('board-2'))
    expect(calls).toEqual(['update'])
    expect(updateIntegration).toHaveBeenCalledWith({
      id: 'int_1',
      config: { boardId: 'board-2', channelId: '' },
    })
  })

  it('leaves status sync alone on a board change when it is off', async () => {
    renderConfig({})
    await chooseBoard('board-2')
    await waitFor(() => expect(calls).toEqual(['update']))
  })

  it('keeps the saved board selected if the webhook cannot move', async () => {
    updateIntegration.mockRejectedValue(new Error('Registration failed'))
    renderConfig({ statusSyncEnabled: true, externalWebhookId: 'hook-1' })
    await chooseBoard('board-2')
    await waitFor(() => expect(screen.getAllByTestId('select')[0]).toHaveValue('board-1'))
    expect(calls).toEqual(['update'])
  })

  it('asks to finish setup when status sync is on without a webhook', async () => {
    renderConfig({ statusSyncEnabled: true })
    expect(await screen.findByText('Turn status sync off and on to finish setup.')).toBeTruthy()
  })

  it('shows no setup hint once the webhook is registered', async () => {
    renderConfig({ statusSyncEnabled: true, externalWebhookId: 'hook-1' })
    await screen.findByText('Bugs')
    expect(screen.queryByText('Turn status sync off and on to finish setup.')).toBeNull()
  })
})
