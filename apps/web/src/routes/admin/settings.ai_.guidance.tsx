import { createFileRoute } from '@tanstack/react-router'
import { useIntl } from 'react-intl'
import { AiSettingsTab } from '@/components/admin/automation/ai-settings-tab'
import { GuidanceRulesCard } from '@/components/admin/automation/guidance-rules-card'
import { DefaultErrorPage } from '@/components/shared/error-page'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { assistantQueries } from '@/lib/client/queries/assistant'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { PERMISSIONS } from '@/lib/shared/permissions'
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
 * Each assistant's guidance, under its name. A rule for the Agent changes what
 * customers are told, so the Agent's list shows only to a holder of
 * ai.customer.manage, and Copilot's only to a holder of ai.teammate.manage.
 */
function AiGuidancePage() {
  const intl = useIntl()
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  const canCopilot = usePermission(PERMISSIONS.AI_TEAMMATE_MANAGE)
  return (
    <AiSettingsTab page="/admin/settings/ai/guidance">
      {canAgent && (
        <section aria-labelledby="ai-guidance-agent" className="space-y-3">
          <h2 id="ai-guidance-agent" className="text-sm font-semibold">
            {intl.formatMessage({
              id: 'automation.agent.guidance.agent.agent',
              defaultMessage: 'Agent',
            })}
          </h2>
          <GuidanceRulesCard agent="agent" />
        </section>
      )}
      {canCopilot && (
        <section aria-labelledby="ai-guidance-copilot" className="space-y-3">
          <h2 id="ai-guidance-copilot" className="text-sm font-semibold">
            {intl.formatMessage({
              id: 'automation.agent.guidance.agent.copilot',
              defaultMessage: 'Copilot',
            })}
          </h2>
          <GuidanceRulesCard agent="copilot" />
        </section>
      )}
    </AiSettingsTab>
  )
}
