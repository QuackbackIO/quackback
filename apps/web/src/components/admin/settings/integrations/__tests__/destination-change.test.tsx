// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import { renderInEnglish } from '@/test/english-intl'
import { GitHubConfig } from '@/integrations/github/ui/github-config'
import { AsanaConfig } from '@/integrations/asana/ui/asana-config'
import { LinearConfig } from '@/integrations/linear/ui/linear-config'
import { JiraConfig } from '@/integrations/jira/ui/jira-config'

vi.mock('@/lib/client/hooks/use-permission', () => ({ useCanOpenSettingsPage: () => false }))
vi.mock('@/lib/client/mutations', () => ({
  useUpdateIntegration: () =>
    useMutation({
      mutationFn: async () => {
        throw new Error('Webhook registration failed')
      },
    }),
}))
vi.mock('@/components/ui/select', () => ({
  Select: ({
    value,
    onValueChange,
    children,
  }: {
    value: string
    onValueChange: (id: string) => void
    children: ReactNode
  }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => children,
  SelectValue: () => null,
  SelectItem: ({ value }: { value: string }) => <option value={value}>{value}</option>,
}))
vi.mock('../status-sync-config', () => ({ StatusSyncConfig: () => null }))
vi.mock('../ticket-status-sync-config', () => ({ TicketStatusSyncConfig: () => null }))
vi.mock('../on-delete-config', () => ({ OnDeleteConfig: () => null }))
vi.mock('../label-to-post', () => ({ LabelToPost: () => null }))
vi.mock('@/lib/server/functions/external-statuses', () => ({
  fetchExternalStatusesFn: async () => [],
}))
const choices = async () => ['first', 'second'].map((id) => ({ id, name: id, fullName: id }))
vi.mock('@/integrations/github/server/functions', () => ({
  fetchGitHubReposFn: () => choices(),
  getGitHubChannelStatusFn: async () => ({}),
}))
vi.mock('@/integrations/asana/server/functions', () => ({ fetchAsanaProjectsFn: () => choices() }))
vi.mock('@/integrations/linear/server/functions', () => ({ fetchLinearTeamsFn: () => choices() }))
vi.mock('@/integrations/jira/server/functions', () => ({
  fetchJiraProjectsFn: () => choices(),
  fetchJiraIssueTypesFn: async () => [{ id: 'issue', name: 'Issue' }],
}))

afterEach(cleanup)

it.each(
  [GitHubConfig, AsanaConfig, LinearConfig, JiraConfig].map((Config) => ({
    Config,
    name: Config.name,
  }))
)('shows the saved destination after a failed webhook move in $name', async ({ Config }) => {
  const channelId = Config === JiraConfig ? 'first:issue' : 'first'
  renderInEnglish(
    <QueryClientProvider client={new QueryClient()}>
      <Config
        integrationId="int_1"
        initialConfig={{ channelId }}
        initialEventMappings={[]}
        enabled
      />
    </QueryClientProvider>
  )
  await screen.findByRole('option', { name: 'second' })
  const [destination, issueType] = screen.getAllByRole('combobox')
  fireEvent.change(destination, { target: { value: 'second' } })
  if (issueType) {
    await screen.findByRole('option', { name: 'issue' })
    fireEvent.change(issueType, { target: { value: 'issue' } })
  }
  await screen.findByText(/Webhook registration failed|Failed to save/i)
  expect(destination).toHaveValue('first')
})
