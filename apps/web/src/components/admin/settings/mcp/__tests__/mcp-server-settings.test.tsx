// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderInEnglish as renderWithIntl } from '@/test/english-intl'

const save = vi.fn()

vi.mock('@tanstack/react-router', () => ({
  useRouter: () => ({ invalidate: vi.fn() }),
}))

vi.mock('@/lib/server/functions/settings', () => ({
  updateDeveloperConfigFn: (arg: unknown) => save(arg),
  fetchDeveloperConfig: vi.fn(),
}))

vi.mock('@/components/admin/upgrade', () => ({
  UpgradeModal: ({ open }: { open: boolean }) =>
    open ? <p>The MCP server is a Pro feature. Upgrade to Pro to enable it.</p> : null,
}))

const { McpServerSettings } = await import('../mcp-server-settings')

function renderInEnglish(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const result = renderWithIntl(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  })
  return { ...result, client }
}

describe('McpServerSettings enable lock', () => {
  it('opens the upgrade modal and does not save when enable is locked', () => {
    renderInEnglish(
      <McpServerSettings
        entitled={false}
        initialEnabled={false}
        initialDynamicRegistrationEnabled
      />
    )
    fireEvent.click(screen.getByLabelText('MCP server'))
    expect(screen.getByText(/The MCP server is a Pro feature/)).toBeTruthy()
    expect(save).not.toHaveBeenCalled()
    expect(screen.getByLabelText('MCP server')).toHaveAttribute('aria-checked', 'false')
  })

  it('saves when the plan includes MCP', async () => {
    renderInEnglish(
      <McpServerSettings entitled initialEnabled={false} initialDynamicRegistrationEnabled />
    )
    fireEvent.click(screen.getByLabelText('MCP server'))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith({ data: { mcpEnabled: true } })
    })
    expect(screen.queryByText(/The MCP server is a Pro feature/)).toBeNull()
  })

  it('still allows turning MCP off when locked', async () => {
    renderInEnglish(
      <McpServerSettings entitled={false} initialEnabled initialDynamicRegistrationEnabled />
    )
    fireEvent.click(screen.getByLabelText('MCP server'))
    await waitFor(() => {
      expect(save).toHaveBeenCalledWith({ data: { mcpEnabled: false } })
    })
    expect(screen.queryByText(/The MCP server is a Pro feature/)).toBeNull()
  })
})

describe('McpServerSettings: a saved toggle refreshes the cached developer config', () => {
  // The Developers page seeds these switches from the cached developer config
  // when the tab mounts again; a save that left the cache alone showed the old
  // value on the way back.
  const developerConfigKey = ['settings', 'developerConfig']

  it.each([{ label: 'MCP server' }, { label: 'Dynamic client registration' }])(
    'invalidates it after saving "$label"',
    async ({ label }) => {
      save.mockResolvedValue(undefined)
      const { client } = renderInEnglish(
        <McpServerSettings entitled initialEnabled initialDynamicRegistrationEnabled />
      )
      client.setQueryData(developerConfigKey, { mcpEnabled: true })
      expect(client.getQueryState(developerConfigKey)?.isInvalidated).toBe(false)

      fireEvent.click(screen.getByLabelText(label))

      await waitFor(() =>
        expect(client.getQueryState(developerConfigKey)?.isInvalidated).toBe(true)
      )
    }
  )
})
