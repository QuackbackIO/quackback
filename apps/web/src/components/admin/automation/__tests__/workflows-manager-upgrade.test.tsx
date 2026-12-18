// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { IntlProvider } from 'react-intl'

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children }: { to: string; children: unknown }) => (
    <a href={to}>{children as never}</a>
  ),
  useNavigate: () => vi.fn(),
  useRouteContext: (opts?: { select?: (context: never) => unknown }) => {
    const context = { settings: { featureFlags: {}, publicWidgetConfig: {} } }
    return opts?.select ? opts.select(context as never) : context
  },
}))

vi.mock('@/lib/server/functions/workflows', () => ({
  listWorkflowsFn: vi.fn().mockResolvedValue([]),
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
vi.mock('@/components/admin/upgrade', () => ({
  UpgradeModal: ({ open }: { open: boolean }) =>
    open ? <p>Workflows are a Business feature. Upgrade to Business to enable it.</p> : null,
}))

const gallery = vi.hoisted(() => Promise.withResolvers<void>())
vi.mock('../workflow-template-gallery', async (importOriginal) => {
  await gallery.promise
  return importOriginal()
})

const { WorkflowsManager } = await import('../workflows-manager')

function renderManager(entitled: boolean) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <IntlProvider locale="en" defaultLocale="en" messages={{}}>
      <QueryClientProvider client={queryClient}>
        <WorkflowsManager entitled={entitled} />
      </QueryClientProvider>
    </IntlProvider>
  )
}

describe('WorkflowsManager create lock', () => {
  it('opens the upgrade modal instead of creating when locked', async () => {
    const user = userEvent.setup()
    renderManager(false)
    await user.click(await screen.findByRole('button', { name: /New workflow/ }))
    await user.click(await screen.findByText('Create from scratch'))
    expect(await screen.findByText(/Workflows are a Business feature/)).toBeTruthy()
  })

  it('lets a teammate dismiss a loading picker, then open it once ready', async () => {
    const user = userEvent.setup()
    renderManager(true)
    const openTemplates = async () => {
      await user.click(await screen.findByRole('button', { name: /New workflow/ }))
      await user.click(await screen.findByRole('menuitem', { name: 'Create from template' }))
    }
    await openTemplates()
    try {
      expect(await screen.findByRole('dialog', { name: 'Loading…' })).toBeTruthy()
      await user.keyboard('{Escape}')
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    } finally {
      gallery.resolve()
    }
    await import('../workflow-template-gallery')
    expect(screen.queryByRole('dialog')).toBeNull()
    await openTemplates()
    expect(await screen.findByRole('dialog', { name: 'Choose a template' })).toBeTruthy()
    expect(screen.queryByText(/Workflows are a Business feature/)).toBeNull()
  })
})
