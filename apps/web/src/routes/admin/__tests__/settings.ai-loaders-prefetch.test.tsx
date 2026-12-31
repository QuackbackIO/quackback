// @vitest-environment happy-dom
/**
 * The AI & Automation route loaders warm the reads their page makes on load,
 * so the server-rendered page carries them and the browser does not fetch
 * them after hydration. The reads mounted here use the same query definitions
 * as the page's cards, so a read the loader misses shows up as a fetch on
 * mount.
 */
import type { ReactNode } from 'react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { EnglishIntl } from '@/test/english-intl'
import { render, renderHook, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: ReactNode }) => children,
}))

const calls: string[] = []
function stub<T>(name: string, value: T) {
  return () => {
    calls.push(name)
    return Promise.resolve(value)
  }
}

vi.mock('@/lib/server/functions/assistant-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/assistant-settings')>()),
  getAssistantSettingsFn: stub('settings', {}),
}))
vi.mock('@/lib/server/functions/assistant-guidance', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/assistant-guidance')>()),
  listGuidanceRulesFn: stub('guidanceRules', []),
  listAssistantToolsFn: stub('tools', []),
}))
vi.mock('@/lib/server/functions/assistant-guidance-stats', () => ({
  getGuidanceRuleStatsFn: stub('guidanceStats', {}),
}))
vi.mock('@/lib/server/functions/assistant-connectors', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/assistant-connectors')>()),
  listConnectorsFn: stub('connectors', { connectors: [] }),
}))
vi.mock('@/lib/server/functions/workflows', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/workflows')>()),
  listWorkflowsFn: stub('workflows', []),
  getWorkflowFn: stub('detail', null),
}))
// Mocked so a warm-up of the run counts would show in the warmed list.
vi.mock('@/lib/server/functions/workflow-reporting', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/workflow-reporting')>()),
  workflowEffectivenessFn: stub('effectiveness', []),
}))
vi.mock('@/lib/server/functions/settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/settings')>()),
  fetchWidgetConfig: stub('widgetConfig', {}),
  fetchWorkflowAbandonedAutoCloseFn: stub('abandonedAutoClose', {}),
  fetchWorkflowCloseSpamFn: stub('closeSpam', {}),
  fetchConversationRoutingFn: stub('routing', {}),
}))
vi.mock('@/lib/server/functions/assistant-documents', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/assistant-documents')>()),
  listAssistantDocumentsFn: stub('documents', []),
}))
vi.mock('@/lib/server/functions/assistant-snippets', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/assistant-snippets')>()),
  listSnippetsFn: stub('snippets', []),
}))
vi.mock('@/lib/server/functions/assistant-web-sources', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/functions/assistant-web-sources')>()),
  listWebsitesFn: stub('websites', { websites: [], dropNotices: [] }),
}))
vi.mock('@/lib/server/functions/entitlement-status', () => ({
  hasEntitlementFn: () => Promise.resolve(true),
}))

const { WorkflowBuilder } =
  await import('@/components/admin/automation/workflow-builder/workflow-builder')
const { assistantQueries } = await import('@/lib/client/queries/assistant')
const { assistantKnowledgeQueries } = await import('@/lib/client/queries/assistant-knowledge')
const { connectorQueries } = await import('@/lib/client/queries/assistant-connectors')
const { settingsQueries } = await import('@/lib/client/queries/settings')
const { workflowsQuery, workflowDetailQuery } = await import('@/lib/client/queries/workflows')

type Loader = (ctx: {
  context: Record<string, unknown>
  params?: { workflowId: string }
}) => Promise<unknown>
async function loaderOf(path: string): Promise<Loader> {
  const { Route } = await import(/* @vite-ignore */ path)
  return (Route as { options: { loader: Loader } }).options.loader
}

let client: QueryClient
beforeEach(() => {
  calls.length = 0
  client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000 } } })
})

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

/** Run a route's loader, then mount the page's reads and list what they fetched. */
async function fetchesAfterLoader(path: string, useReads: () => void, context = {}) {
  const loader = await loaderOf(path)
  await loader({
    context: {
      queryClient: client,
      billingEnabled: false,
      settings: { featureFlags: { supportInbox: true } },
      ...context,
    },
  })
  const warmed = [...calls].sort()
  calls.length = 0
  renderHook(useReads, { wrapper })
  await waitFor(() => expect(client.isFetching()).toBe(0))
  return { warmed, afterMount: [...calls] }
}

/** The settings and the reads of the Training page's Guidance section. */
function useAgentSettingsReads() {
  useQuery(assistantQueries.settings())
  useQuery(assistantQueries.guidanceRules())
  useQuery(assistantQueries.guidanceRuleStats())
}

describe('AI & Automation loaders', () => {
  it('/admin/settings/ai/setup warms the settings', async () => {
    const { warmed, afterMount } = await fetchesAfterLoader(
      '@/routes/admin/settings.ai_.setup',
      () => {
        useQuery(assistantQueries.settings())
      },
      { permissions: ['ai.customer.manage'] }
    )
    expect(afterMount).toEqual([])
    expect(warmed).toEqual(['settings'])
  })

  it('/admin/settings/ai/training warms the settings, the guidance and every library list', async () => {
    const { warmed, afterMount } = await fetchesAfterLoader(
      '@/routes/admin/settings.ai_.training',
      () => {
        useAgentSettingsReads()
        useQuery(assistantKnowledgeQueries.documents())
        useQuery(assistantKnowledgeQueries.websites())
        useQuery(assistantKnowledgeQueries.snippets())
      },
      { permissions: ['ai.teammate.manage'] }
    )
    expect(afterMount).toEqual([])
    expect(warmed).toEqual([
      'documents',
      'guidanceRules',
      'guidanceStats',
      'settings',
      'snippets',
      'websites',
    ])
  })

  it('/admin/settings/ai/actions warms the built-in tools card', async () => {
    const { warmed, afterMount } = await fetchesAfterLoader(
      '@/routes/admin/settings.ai_.actions',
      () => {
        useQuery(connectorQueries.list())
        useQuery(assistantQueries.settings())
        useQuery(assistantQueries.tools())
      }
    )
    expect(afterMount).toEqual([])
    expect(warmed).toEqual(['connectors', 'settings', 'tools'])
  })

  it('/admin/settings/workflows warms the list and every switch', async () => {
    const { warmed, afterMount } = await fetchesAfterLoader(
      '@/routes/admin/settings.workflows',
      () => {
        useQuery(workflowsQuery())
        useQuery(settingsQueries.workflowAbandonedAutoClose())
        useQuery(settingsQueries.workflowCloseSpam())
        useQuery(settingsQueries.conversationRouting())
      },
      { permissions: ['workflow.manage', 'routing.manage'] }
    )
    expect(afterMount).toEqual([])
    expect(warmed).toEqual(['abandonedAutoClose', 'closeSpam', 'routing', 'workflows'])
  })

  it('/admin/settings/workflows skips the page reads when the page redirects away', async () => {
    const loader = await loaderOf('@/routes/admin/settings.workflows')
    await loader({
      context: { queryClient: client, billingEnabled: false, settings: { featureFlags: {} } },
    })
    expect(calls).not.toContain('workflows')
    expect(calls).not.toContain('closeSpam')
  })
})

it.each([false, true])(
  'refreshes the workflow once before mounting the editor (cached: %s)',
  async (cached) => {
    const loader = await loaderOf('@/routes/admin/settings_.workflows.$workflowId')
    const workflowId = 'wf_1'
    const { queryKey } = workflowDetailQuery(workflowId)
    if (cached) await client.fetchQuery(workflowDetailQuery(workflowId))
    await loader({ context: { queryClient: client }, params: { workflowId } })
    expect(client.getQueryState(queryKey)?.dataUpdateCount).toBe(cached ? 2 : 1)
    const view = render(
      <EnglishIntl>
        <WorkflowBuilder workflowId={workflowId} />
      </EnglishIntl>,
      { wrapper }
    )
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(client.getQueryState(queryKey)?.dataUpdateCount).toBe(cached ? 2 : 1)
    view.unmount()
  }
)
