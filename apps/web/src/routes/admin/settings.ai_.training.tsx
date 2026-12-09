import { lazy, Suspense, useRef } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { AiSettingsTab } from '@/components/admin/automation/ai-settings-tab'
import { KnowledgeSourcesCard } from '@/components/admin/automation/assistant-knowledge-card'
import { GuidanceRulesCard } from '@/components/admin/automation/guidance-rules-card'
import { useTrainingSectionHead } from '@/components/admin/automation/training-sections'
import { useScrollToTrainingSection } from '@/components/admin/automation/use-scroll-to-training-section'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { DefaultErrorPage } from '@/components/shared/error-page'
import type { TrainingSection } from '@/lib/shared/ai-training-sections'
import { assistantQueries } from '@/lib/client/queries/assistant'
import { assistantKnowledgeQueries } from '@/lib/client/queries/assistant-knowledge'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

// The three libraries come as one lazy chunk, loaded once for the page, so
// the other settings pages do not carry them.
const loadLibraries = () => import('@/components/admin/automation/knowledge/knowledge-libraries')
const DocumentsView = lazy(() => loadLibraries().then((m) => ({ default: m.DocumentsView })))
const WebsitesView = lazy(() => loadLibraries().then((m) => ({ default: m.WebsitesView })))
const SnippetsView = lazy(() => loadLibraries().then((m) => ({ default: m.SnippetsView })))

export const Route = createFileRoute('/admin/settings/ai_/training')({
  head: adminPageHead('Quackback AI training'),
  beforeLoad: ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/ai/training')
  },
  // The page reads its settings, the Guidance section the rules and their
  // stats, and each library its list. Warming them all means the page finds
  // them loaded, with one request instead of one per section; a failed warm
  // is left to the section that reads it.
  loader: async ({ context }) => {
    const { queryClient } = context
    await Promise.all([
      queryClient.ensureQueryData(assistantQueries.settings()),
      warmQuery(queryClient, assistantQueries.guidanceRules()),
      warmQuery(queryClient, assistantQueries.guidanceRuleStats()),
      warmQuery(queryClient, assistantKnowledgeQueries.documents()),
      warmQuery(queryClient, assistantKnowledgeQueries.websites()),
      warmQuery(queryClient, assistantKnowledgeQueries.websiteDropNotices()),
      warmQuery(queryClient, assistantKnowledgeQueries.snippets()),
    ])
    return seedAdminAreas(context.personLocale, 'adminAutomation')
  },
  errorComponent: ({ error, reset }) => (
    <DefaultErrorPage error={error} reset={reset} fullPage={false} />
  ),
  component: AiTrainingPage,
})

/**
 * Everything Quackback AI learns from, as one page of sections: Sources,
 * Documents, Websites, Q&A and Guidance. Each section has its own action and
 * an anchor (`#qa`) a link can land on. Any AI manager opens it; inside, an
 * item on an assistant the viewer does not manage is shown, not changeable
 * (the server enforces it).
 */
function AiTrainingPage() {
  const sections = useRef<HTMLDivElement>(null)
  useScrollToTrainingSection(sections)
  const documentsHead = useTrainingSectionHead('documents')
  const websitesHead = useTrainingSectionHead('websites')
  const qaHead = useTrainingSectionHead('qa')
  return (
    <AiSettingsTab page="/admin/settings/ai/training">
      <div ref={sections} className="space-y-6">
        <KnowledgeSourcesCard />
        <Suspense
          fallback={
            <>
              <SectionLoading section="documents" />
              <SectionLoading section="websites" />
              <SectionLoading section="qa" />
            </>
          }
        >
          <DocumentsView head={documentsHead} />
          <WebsitesView head={websitesHead} />
          <SnippetsView head={qaHead} />
        </Suspense>
        <GuidanceRulesCard />
      </div>
    </AiSettingsTab>
  )
}

/** A library's section, headed and anchored, while the libraries' chunk loads. */
function SectionLoading({ section }: { section: TrainingSection }) {
  const intl = useIntl()
  const head = useTrainingSectionHead(section)
  return (
    <SettingsCard {...head}>
      <p role="status" className="text-sm text-muted-foreground">
        {intl.formatMessage({
          id: 'automation.knowledge.library.loading',
          defaultMessage: 'Loading…',
        })}
      </p>
    </SettingsCard>
  )
}
