// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { renderInEnglish } from '@/test/english-intl'
import { verifyOAuthState } from '@/lib/server/auth/oauth-state'
import { SlackConfig } from '../slack-config'

vi.mock('@tanstack/react-start', async (original) => {
  const { withServerFnsInProcess } = await import('@/test/server-fns-in-process')
  return withServerFnsInProcess(await original())
})
vi.mock('@/lib/server/functions/auth-helpers', () => ({
  requireAuth: async () => ({ settings: { id: 'workspace_1' }, principal: { id: 'principal_1' } }),
}))
vi.mock('@/lib/server/domains/platform-credentials/platform-credential.service', () => ({
  hasPlatformCredentials: async () => true,
}))
vi.mock('@/lib/server/config', () => ({ config: { baseUrl: 'https://workspace.example' } }))
vi.mock('@/lib/server/secret-key', () => ({ activeSecretKey: () => 'test-signing-key' }))
vi.mock('@tanstack/react-router', () => ({ useSearch: () => ({}), useNavigate: () => vi.fn() }))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ data: [] }),
  useQueryClient: () => ({}),
}))
vi.mock('@/lib/client/queries/admin', () => ({ adminQueries: { boards: () => ({}) } }))
vi.mock('@/lib/client/mutations', () => ({
  useUpdateIntegration: () => ({}),
  useDeleteIntegration: () => ({}),
}))
vi.mock('../slack-agent-card', () => ({ SlackAgentCard: () => null }))
vi.mock('@/components/admin/settings/integrations/shared/notification-channel-router', () => ({
  NotificationChannelRouter: ({ feedback }: { feedback: ReactNode }) => feedback,
}))

afterEach(cleanup)

it('starts scope reauthorization with a signed state for the current workspace', async () => {
  renderInEnglish(
    <SlackConfig
      integrationId="int_existing"
      initialConfig={{ scopes: 'chat:write' }}
      initialEventMappings={[]}
      enabled
    />
  )
  const reconnect = screen.getByText('Reconnect Slack')
  expect(reconnect).not.toHaveAttribute('href', '/oauth/slack/connect')
  fireEvent.click(reconnect)
  await waitFor(() => expect(window.location.pathname).toBe('/oauth/slack/connect'))
  const state = new URLSearchParams(window.location.search).get('state')
  expect(verifyOAuthState(state ?? '')).toMatchObject({
    type: 'slack_oauth',
    workspaceId: 'workspace_1',
    principalId: 'principal_1',
  })
})

it('does not offer to reconnect while Slack is paused, because that would resume it', () => {
  renderInEnglish(
    <SlackConfig
      integrationId="int_existing"
      initialConfig={{ scopes: 'chat:write' }}
      initialEventMappings={[]}
      enabled={false}
    />
  )
  expect(screen.queryByText('Reconnect Slack')).toBeNull()
})
