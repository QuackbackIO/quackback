import { lazy, Suspense, useState } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { useIntl } from 'react-intl'
import { ArrowUpTrayIcon, PlusIcon } from '@heroicons/react/16/solid'
import { AiSettingsTab } from '@/components/admin/automation/ai-settings-tab'
import { KnowledgeSourcesCard } from '@/components/admin/automation/assistant-knowledge-card'
import {
  KnowledgeViewSwitch,
  type KnowledgeView,
} from '@/components/admin/automation/knowledge/knowledge-view-switch'
import { Button } from '@/components/ui/button'
import { DefaultErrorPage } from '@/components/shared/error-page'
import { assistantQueries } from '@/lib/client/queries/assistant'
import { assistantKnowledgeQueries } from '@/lib/client/queries/assistant-knowledge'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { adminPageHead } from '@/lib/client/admin-head'

// The libraries load, as one chunk, only when one is opened, so Sources (the
// default) and the other settings pages do not carry them.
const loadLibraries = () => import('@/components/admin/automation/knowledge/knowledge-libraries')
const DocumentsView = lazy(() => loadLibraries().then((m) => ({ default: m.DocumentsView })))
const SnippetsView = lazy(() => loadLibraries().then((m) => ({ default: m.SnippetsView })))
const WebsitesView = lazy(() => loadLibraries().then((m) => ({ default: m.WebsitesView })))

interface KnowledgeSearch {
  /** Which view is open; absent means Sources. */
  view?: 'documents' | 'snippets' | 'websites'
}

export const Route = createFileRoute('/admin/settings/ai_/knowledge')({
  head: adminPageHead('Quackback AI knowledge'),
  validateSearch: (search: Record<string, unknown>): KnowledgeSearch =>
    search.view === 'documents' || search.view === 'snippets' || search.view === 'websites'
      ? { view: search.view }
      : {},
  beforeLoad: ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/ai/knowledge')
  },
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData(assistantQueries.settings())
  },
  errorComponent: ({ error, reset }) => (
    <DefaultErrorPage error={error} reset={reset} fullPage={false} />
  ),
  component: AiKnowledgePage,
})

function AiKnowledgePage() {
  const intl = useIntl()
  const { view: libraryView } = Route.useSearch()
  const view: KnowledgeView = libraryView ?? 'sources'
  // Each press of the header button asks the open library to act once; a
  // press counts only for the library it was made on.
  const [pressed, setPressed] = useState({ view, count: 0 })
  const request = pressed.view === view ? pressed.count : 0
  const ask = () => setPressed({ view, count: request + 1 })
  // The library that has mounted and can take a press. Until the open one has
  // (its lazy chunk still loading), the header button is disabled, so a press
  // is never lost.
  const [readyView, setReadyView] = useState<KnowledgeView | null>(null)
  const waiting = readyView !== view
  // The counts load beside a library, never blocking it. Sources, the
  // default view, asks for none: it stays as light as the other tabs.
  const libraryOpen = libraryView !== undefined
  const documents = useQuery({ ...assistantKnowledgeQueries.documents(), enabled: libraryOpen })
  const snippets = useQuery({ ...assistantKnowledgeQueries.snippets(), enabled: libraryOpen })
  const webSources = useQuery({ ...assistantKnowledgeQueries.webSources(), enabled: libraryOpen })
  const websiteCount = webSources.data
    ? new Set(webSources.data.map((page) => hostOf(page.url))).size
    : undefined

  const action =
    view === 'documents' ? (
      <Button size="sm" onClick={ask} disabled={waiting}>
        <ArrowUpTrayIcon className="size-4" />
        {intl.formatMessage({
          id: 'automation.knowledge.documents.upload',
          defaultMessage: 'Upload',
        })}
      </Button>
    ) : view === 'snippets' ? (
      <Button size="sm" onClick={ask} disabled={waiting}>
        <PlusIcon className="size-4" />
        {intl.formatMessage({
          id: 'automation.knowledge.snippets.new',
          defaultMessage: 'New snippet',
        })}
      </Button>
    ) : view === 'websites' ? (
      <Button size="sm" onClick={ask} disabled={waiting}>
        <PlusIcon className="size-4" />
        {intl.formatMessage({
          id: 'automation.knowledge.websites.add',
          defaultMessage: 'Add website',
        })}
      </Button>
    ) : undefined

  return (
    <AiSettingsTab page="/admin/settings/ai/knowledge" actions={action}>
      <div className="space-y-6">
        <KnowledgeViewSwitch
          current={view}
          counts={{
            documents: documents.data?.length,
            snippets: snippets.data?.length,
            websites: websiteCount,
          }}
        />
        {view === 'sources' ? (
          <KnowledgeSourcesCard />
        ) : (
          <Suspense
            fallback={
              <div className="rounded-panel border bg-card p-6" role="status">
                <p className="text-sm text-muted-foreground">
                  {intl.formatMessage({
                    id: 'automation.knowledge.library.loading',
                    defaultMessage: 'Loading…',
                  })}
                </p>
              </div>
            }
          >
            {view === 'documents' && (
              <DocumentsView uploadRequest={request} onReady={() => setReadyView('documents')} />
            )}
            {view === 'snippets' && (
              <SnippetsView createRequest={request} onReady={() => setReadyView('snippets')} />
            )}
            {view === 'websites' && (
              <WebsitesView createRequest={request} onReady={() => setReadyView('websites')} />
            )}
          </Suspense>
        )}
      </div>
    </AiSettingsTab>
  )
}

/** A page's host, how the Websites view groups pages into websites. */
function hostOf(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return url
  }
}
