// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { IntlProvider } from 'react-intl'

const hoisted = vi.hoisted(() => ({
  search: {} as Record<string, unknown>,
  queries: [] as { queryKey: readonly unknown[]; enabled?: boolean }[],
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: Record<string, unknown>) => ({
    options,
    useSearch: () => hoisted.search,
  }),
  useBlocker: () => ({ status: 'idle', reset: vi.fn(), proceed: vi.fn() }),
  Link: ({ children, search }: { children?: ReactNode; search?: { view?: string } }) => (
    <a data-view={search?.view ?? 'sources'}>{children}</a>
  ),
}))
vi.mock('@tanstack/react-query', () => ({
  useQuery: (options: { queryKey: readonly unknown[]; enabled?: boolean }) => {
    hoisted.queries.push(options)
    return { isPending: false, isError: false, data: undefined }
  },
  queryOptions: (options: unknown) => options,
}))
vi.mock('@/lib/client/hooks/use-permission', () => ({ usePermission: () => true }))
vi.mock('@/components/admin/settings/settings-page', () => ({
  SettingsPage: ({ children, actions }: { children?: ReactNode; actions?: ReactNode }) => (
    <div>
      <header>{actions}</header>
      {children}
    </div>
  ),
}))
vi.mock('@/components/admin/automation/assistant-knowledge-card', () => ({
  KnowledgeSourcesCard: () => <p>sources grid</p>,
}))
vi.mock('@/components/admin/automation/knowledge/knowledge-libraries', () => ({
  DocumentsView: () => <p>documents library</p>,
  SnippetsView: () => <p>snippets library</p>,
  WebsitesView: () => <p>websites library</p>,
}))
vi.mock('@/lib/server/functions/assistant-documents', () => ({ listAssistantDocumentsFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-snippets', () => ({ listSnippetsFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-web-sources', () => ({ listWebSourcesFn: vi.fn() }))
vi.mock('@/lib/server/functions/assistant-settings', () => ({ getAssistantSettingsFn: vi.fn() }))

const { Route } = await import('../settings.ai_.knowledge')
const options = (
  Route as unknown as {
    options: {
      component: () => ReactNode
      validateSearch: (search: Record<string, unknown>) => Record<string, unknown>
    }
  }
).options
const KnowledgePage = options.component

function renderPage(search: Record<string, unknown>) {
  hoisted.search = search
  hoisted.queries = []
  return render(
    <IntlProvider locale="en" defaultLocale="en">
      <KnowledgePage />
    </IntlProvider>
  )
}

const libraryQueries = () => hoisted.queries.filter((q) => q.queryKey.includes('knowledge'))

afterEach(cleanup)

describe('Knowledge tab', () => {
  it('takes only a known library from ?view=', () => {
    expect(options.validateSearch({ view: 'documents' })).toEqual({ view: 'documents' })
    expect(options.validateSearch({ view: 'websites' })).toEqual({ view: 'websites' })
    expect(options.validateSearch({ view: 'sources' })).toEqual({})
    expect(options.validateSearch({ view: 'nope' })).toEqual({})
  })

  it('opens on Sources, with no header action and no library lists asked for', () => {
    renderPage({})
    expect(screen.getByText('sources grid')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(libraryQueries()).toHaveLength(3)
    expect(libraryQueries().every((q) => q.enabled === false)).toBe(true)
  })

  it.each([
    ['documents', 'documents library', 'Upload'],
    ['snippets', 'snippets library', 'New snippet'],
    ['websites', 'websites library', 'Add website'],
  ])('opens the %s library from the URL with its header action', async (view, text, action) => {
    renderPage({ view })
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.queryByText('sources grid')).toBeNull()
    expect(screen.getByRole('button', { name: action })).toBeInTheDocument()
    expect(libraryQueries().every((q) => q.enabled === true)).toBe(true)
  })
})
