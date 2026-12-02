import { createFileRoute } from '@tanstack/react-router'
import { AiSettingsTab } from '@/components/admin/automation/ai-settings-tab'
import { KnowledgeSourcesCard } from '@/components/admin/automation/assistant-knowledge-card'
import { DefaultErrorPage } from '@/components/shared/error-page'
import { assistantQueries } from '@/lib/client/queries/assistant'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { adminPageHead } from '@/lib/client/admin-head'

export const Route = createFileRoute('/admin/settings/ai_/knowledge')({
  head: adminPageHead('Quackback AI knowledge'),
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
  return (
    <AiSettingsTab page="/admin/settings/ai/knowledge">
      <KnowledgeSourcesCard />
    </AiSettingsTab>
  )
}
