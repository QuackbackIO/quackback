// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({ options }),
  useBlocker: () => ({ status: 'idle', reset: vi.fn(), proceed: vi.fn() }),
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: () => ({ isPending: false, isError: false, data: undefined }),
  queryOptions: (options: unknown) => options,
}))
vi.mock('@/components/admin/settings/settings-page', () => ({
  SettingsPage: ({ children, actions }: { children?: ReactNode; actions?: ReactNode }) => (
    <div>
      <header data-testid="page-header">{actions}</header>
      {children}
    </div>
  ),
}))
vi.mock('@/components/admin/automation/assistant-knowledge-card', () => ({
  KnowledgeSourcesCard: () => <section id="sources">sources grid</section>,
}))
vi.mock('@/components/admin/automation/guidance-rules-card', () => ({
  GuidanceRulesCard: () => <section id="guidance">shared guidance list</section>,
}))
vi.mock('@/components/admin/automation/knowledge/knowledge-libraries', () => ({
  DocumentsView: () => <section id="documents">documents library</section>,
  WebsitesView: () => <section id="websites">websites library</section>,
  SnippetsView: () => <section id="qa">qa library</section>,
}))
vi.mock('@/lib/server/functions/assistant-settings', () => ({ getAssistantSettingsFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-guidance', () => ({
  listGuidanceRulesFn: vi.fn(),
  listAssistantToolsFn: vi.fn(),
}))
vi.mock('@/lib/server/functions/assistant-guidance-stats', () => ({
  getGuidanceRuleStatsFn: vi.fn(),
}))

const { Route } = await import('../settings.ai_.training')
const TrainingPage = (Route as unknown as { options: { component: () => ReactNode } }).options
  .component

function renderPage() {
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <TrainingPage />
    </IntlProvider>
  )
}

afterEach(cleanup)

describe('Training tab', () => {
  // First: the lazy chunk, once loaded, stays loaded for the tests after.
  it('heads and anchors the library sections while their chunk loads', () => {
    const { container } = renderPage()
    // Before the lazy chunk resolves, every anchor is already on the page.
    const ids = [...container.querySelectorAll('section[id]')].map((s) => s.id)
    expect(ids).toEqual(['sources', 'documents', 'websites', 'qa', 'guidance'])
    expect(screen.getByRole('heading', { name: 'Q&A' })).toBeInTheDocument()
  })

  it('is one page of sections, in order, each with its anchor', async () => {
    const { container } = renderPage()
    expect(await screen.findByText('qa library')).toBeInTheDocument()
    const ids = [...container.querySelectorAll('section[id]')].map((s) => s.id)
    expect(ids).toEqual(['sources', 'documents', 'websites', 'qa', 'guidance'])
  })

  it('puts no action in the page header: each section has its own', async () => {
    renderPage()
    expect(await screen.findByText('websites library')).toBeInTheDocument()
    expect(screen.getByTestId('page-header')).toBeEmptyDOMElement()
  })
})
