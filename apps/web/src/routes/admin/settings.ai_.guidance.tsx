import { createFileRoute } from '@tanstack/react-router'
import { AiSettingsTab } from '@/components/admin/automation/ai-settings-tab'
import { GuidanceRulesCard } from '@/components/admin/automation/guidance-rules-card'
import { DefaultErrorPage } from '@/components/shared/error-page'
import { assistantQueries } from '@/lib/client/queries/assistant'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { adminPageHead } from '@/lib/client/admin-head'

export const Route = createFileRoute('/admin/settings/ai_/guidance')({
  head: adminPageHead('Quackback AI guidance'),
  beforeLoad: ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/ai/guidance')
  },
  // The page reads its settings, and the guidance cards read the rules and
  // their stats. Warming them means the page finds all three loaded; a failed
  // warm is left to the cards.
  loader: async ({ context }) => {
    const { queryClient } = context
    await Promise.all([
      queryClient.ensureQueryData(assistantQueries.settings()),
      warmQuery(queryClient, assistantQueries.guidanceRules()),
      warmQuery(queryClient, assistantQueries.guidanceRuleStats()),
    ])
  },
  errorComponent: ({ error, reset }) => (
    <DefaultErrorPage error={error} reset={reset} fullPage={false} />
  ),
  component: AiGuidancePage,
})

/**
 * One shared list of guidance for the Agent and Copilot. A rule for the Agent
 * changes what customers are told, so its switch and its edits need
 * ai.customer.manage; Copilot's need ai.teammate.manage (the server enforces
 * both; the card only mirrors them).
 */
function AiGuidancePage() {
  return (
    <AiSettingsTab page="/admin/settings/ai/guidance">
      <GuidanceRulesCard />
    </AiSettingsTab>
  )
}
