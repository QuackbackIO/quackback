import { lazy, Suspense } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { AdditionalInstructionsCard } from '@/components/admin/automation/additional-instructions-card'
import { AiSettingsTab } from '@/components/admin/automation/ai-settings-tab'
import { AssistantIdentityCard } from '@/components/admin/automation/assistant-identity-card'
import { AssistantVoiceCard } from '@/components/admin/automation/assistant-basics-card'
import { WhereItWorksCard } from '@/components/admin/automation/where-it-works-card'
import type { PlanNoticeFeature } from '@/components/admin/settings/plan-feature-notice-body'
import { DefaultErrorPage } from '@/components/shared/error-page'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { useCloudEnabled } from '@/lib/client/hooks/use-root-context'
import { assistantQueries } from '@/lib/client/queries/assistant'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

export const Route = createFileRoute('/admin/settings/ai_/setup')({
  head: adminPageHead('Quackback AI setup'),
  beforeLoad: ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/ai/setup')
  },
  loader: async ({ context }) => {
    await context.queryClient.ensureQueryData(assistantQueries.settings())
    return seedAdminAreas(context.personLocale, 'adminAutomation')
  },
  errorComponent: ({ error, reset }) => (
    <DefaultErrorPage error={error} reset={reset} fullPage={false} />
  ),
  component: AiSetupPage,
})

/**
 * Where Quackback AI works, then the Agent's identity, voice and writing
 * guidelines. Those three change what customers see, so they show only to a
 * holder of ai.customer.manage.
 */
function AiSetupPage() {
  const canAgent = usePermission(PERMISSIONS.AI_CUSTOMER_MANAGE)
  return (
    <AiSettingsTab
      page="/admin/settings/ai/setup"
      notice={<PlanFeatureNotice feature="aiAssistant" />}
    >
      <WhereItWorksCard />
      {canAgent && (
        <>
          <AssistantIdentityCard />
          <AssistantVoiceCard />
          <AdditionalInstructionsCard />
        </>
      )}
    </AiSettingsTab>
  )
}

/**
 * The paused notice. The plan billing check lives in this route rather than a
 * shared module, so without plan billing the page loads no extra chunk.
 */
const PlanFeatureNoticeBody = lazy(
  () => import('@/components/admin/settings/plan-feature-notice-body')
)

function PlanFeatureNotice({ feature }: { feature: PlanNoticeFeature }) {
  if (!useCloudEnabled()) return null
  return (
    <Suspense fallback={null}>
      <PlanFeatureNoticeBody feature={feature} />
    </Suspense>
  )
}
