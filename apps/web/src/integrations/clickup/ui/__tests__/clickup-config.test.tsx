// @vitest-environment happy-dom
/**
 * <ClickUpConfig>: the chosen space is saved apart from the workspace id that
 * webhook registration needs, and an install whose status sync was turned on
 * before ClickUp's signing secret was kept asks the admin to finish setup.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReactNode } from 'react'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { renderInEnglish } from '@/test/english-intl'

const mutate = vi.fn()

vi.mock('@/lib/client/mutations', () => ({
  useUpdateIntegration: () => ({ mutate, isPending: false }),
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
vi.mock('@/integrations/clickup/server/functions', () => ({
  fetchClickUpSpacesFn: async () => [
    { id: 'space-1', name: 'Product' },
    { id: 'space-2', name: 'Support' },
  ],
  fetchClickUpListsFn: async () => [{ id: 'list-1', name: 'Feedback' }],
}))

import { ClickUpConfig } from '../clickup-config'

const FINISH_SETUP = 'Turn status sync off and on to finish setup.'

function renderConfig(config: Record<string, unknown>) {
  return renderInEnglish(
    <ClickUpConfig
      integrationId="int_1"
      initialConfig={{ teamId: 'team-1', ...config }}
      initialEventMappings={[]}
      enabled
    />
  )
}

beforeEach(() => mutate.mockReset())
afterEach(cleanup)

describe('ClickUpConfig', () => {
  it('saves the chosen space without overwriting the workspace id', async () => {
    renderConfig({})
    await screen.findByText('Support')
    fireEvent.change(screen.getAllByTestId('select')[0], { target: { value: 'space-2' } })
    await waitFor(() =>
      expect(mutate).toHaveBeenCalledWith({
        id: 'int_1',
        config: { spaceId: 'space-2', channelId: '' },
      })
    )
  })

  it('asks to finish setup when status sync is on without the secret ClickUp issued', async () => {
    renderConfig({ statusSyncEnabled: true, webhookSecret: 'generated' })
    expect(await screen.findByText(FINISH_SETUP)).toBeTruthy()
  })

  it('shows no setup hint once ClickUp issued the signing secret', async () => {
    renderConfig({ statusSyncEnabled: true, webhookSecretFromProvider: true })
    await screen.findByText('Support')
    expect(screen.queryByText(FINISH_SETUP)).toBeNull()
  })
})
