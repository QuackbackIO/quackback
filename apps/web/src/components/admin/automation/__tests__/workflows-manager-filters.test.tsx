// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { toast, Toaster } from 'sonner'
import { IntlProvider } from 'react-intl'
import type { WorkflowDTO } from '@/lib/server/functions/workflows'
import de from '@/locales/de.json'

const navigate = vi.fn()
vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: unknown }) => (
    <a href={to}>{children as never}</a>
  ),
  useNavigate: () => navigate,
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = { settings: { featureFlags: {}, publicWidgetConfig: {} } }
    return opts?.select ? opts.select(context as never) : context
  },
}))

const base = {
  sortOrder: 0,
  triggerType: 'conversation.created',
  triggerSettings: {},
  graph: { nodes: [{ id: 't', type: 'trigger' }], edges: [] },
  createdBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
}

vi.mock('@/lib/server/functions/workflows', () => ({
  listWorkflowsFn: vi.fn().mockResolvedValue([
    { ...base, id: 'w1', name: 'Welcome tour', class: 'customer_facing', status: 'live' },
    {
      ...base,
      id: 'w2',
      name: 'Billing triage',
      class: 'customer_facing',
      status: 'draft',
      triggerSettings: {
        audience: {
          any: [
            { field: 'conversation.inbound_address', op: 'eq', value: 'studio@folio.example' },
            { field: 'conversation.inbound_address', op: 'neq', value: 'docs@folio.example' },
          ],
        },
      },
    },
    { ...base, id: 'w3', name: 'Nightly tidy', class: 'background', status: 'live' },
  ]),
  getWorkflowFn: vi.fn(),
  listWorkflowVersionsFn: vi.fn(),
  listRunnableWorkflowsFn: vi.fn(),
  createWorkflowFn: vi.fn(),
  updateWorkflowFn: vi.fn(),
  setWorkflowStatusFn: vi.fn(),
  deleteWorkflowFn: vi.fn(),
  reorderWorkflowsFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/workflow-reporting', () => ({
  workflowEffectivenessFn: vi.fn().mockResolvedValue([]),
  workflowRunsFn: vi.fn(),
  workflowRunTimelineFn: vi.fn(),
}))

const { listWorkflowsFn, setWorkflowStatusFn } = await import('@/lib/server/functions/workflows')
const { WorkflowsManager } = await import('../workflows-manager')

afterEach(cleanup)

function renderManager(locale = 'en') {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <IntlProvider locale={locale} defaultLocale="en" messages={locale === 'de' ? de : {}}>
      <QueryClientProvider client={queryClient}>
        <WorkflowsManager />
      </QueryClientProvider>
    </IntlProvider>
  )
}

describe('WorkflowsManager toolbar', () => {
  it.each(['en', 'de'])(
    'opens a resumed workflow from the missing choice warning in %s',
    async (locale) => {
      navigate.mockClear()
      const german = locale === 'de'
      const activate = german ? de['admin.automation.workflows.setLive'] : 'Set live'
      const user = userEvent.setup()
      const workflow: WorkflowDTO = {
        ...base,
        id: 'w4',
        name: 'Route chats',
        class: 'background',
        status: 'paused',
        graph: {
          nodes: [
            { id: 'start', type: 'trigger' },
            {
              id: 'step',
              type: 'action',
              action: { type: 'assign_team', teamId: 'needs-setup-team' },
            },
          ],
          edges: [{ from: 'start', to: 'step' }],
        },
      }
      vi.mocked(listWorkflowsFn).mockResolvedValueOnce([workflow])
      vi.mocked(setWorkflowStatusFn).mockResolvedValueOnce({
        ...workflow,
        status: 'live',
        resumeWarning: {
          code: 'WORKFLOW_SETUP_REQUIRED',
          choice: 'assign_team',
          message: 'Choose a team for each assignment.',
        },
      })
      render(<Toaster />)
      renderManager(locale)
      await user.click(
        await screen.findByRole('button', { name: /for Route chats|für Route chats/ })
      )
      await user.click(await screen.findByRole('menuitem', { name: activate }))
      await user.click(await screen.findByRole('button', { name: activate }))
      const reason = await screen.findByText(
        german
          ? de['admin.automation.graph.issue.chooseTeam']
          : 'Choose a team for each assignment.'
      )
      expect(reason.closest('[data-type="warning"]')).toHaveTextContent('Route chats · Live')
      await user.click(
        screen.getByRole('button', {
          name: german ? de['admin.automation.workflows.editor.resolve'] : 'Finish setup',
        })
      )
      expect(navigate).toHaveBeenCalledWith({
        to: '/admin/settings/workflows/$workflowId',
        params: { workflowId: 'w4' },
      })
      toast.dismiss()
    }
  )

  it('has a search box and one Filter button instead of status and type selects', async () => {
    renderManager()
    await screen.findByRole('button', { name: 'Welcome tour' })
    expect(screen.getByRole('textbox', { name: 'Search workflows…' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Filter' })).toBeInTheDocument()
    expect(screen.queryByRole('combobox')).toBeNull()
  })

  it('narrows the list to the picked status and lets All clear it', async () => {
    const user = userEvent.setup()
    renderManager()
    await screen.findByRole('button', { name: 'Billing triage' })
    await user.click(await screen.findByRole('button', { name: 'Draft 1' }))
    expect(screen.getByRole('button', { name: 'Billing triage' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Welcome tour' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Nightly tidy' })).toBeNull()

    await user.click(screen.getByRole('button', { name: 'All 3' }))
    expect(await screen.findByRole('button', { name: 'Welcome tour' })).toBeInTheDocument()
  })

  it('shows why an address matched, while keeping drafts and filters in the same list', async () => {
    const user = userEvent.setup()
    renderManager()
    const address = 'studio@folio.example'
    await screen.findByRole('button', { name: 'Billing triage' })
    const search = screen.getByRole('textbox', { name: 'Search workflows…' })
    expect(screen.queryByText(address)).toBeNull()
    await user.type(search, ' Studio ')
    expect(screen.getByText(address)).toHaveAttribute('dir', 'ltr')
    expect(screen.queryByRole('button', { name: 'Welcome tour' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Draft 1' }))
    await user.clear(search)
    await user.type(search, 'DOCS@FOLIO.EXAMPLE')
    expect(screen.getByText('docs@folio.example')).toBeInTheDocument()
    expect(screen.queryByText(address)).toBeNull()
    await user.clear(search)
    expect(screen.queryByText('docs@folio.example')).toBeNull()
    expect(screen.getByRole('button', { name: 'Billing triage' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Welcome tour' })).toBeNull()
  })

  it('renders at table width under the standard page header', async () => {
    const { container } = renderManager()
    await screen.findByRole('button', { name: 'Welcome tour' })
    expect(container.querySelector('[data-settings-page-body]')?.className).toContain('max-w-5xl')
    expect(screen.getByRole('heading', { level: 1, name: 'Workflows' })).toBeInTheDocument()
  })
})
