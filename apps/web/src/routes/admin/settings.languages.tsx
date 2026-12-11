import { lazy, Suspense } from 'react'
import { createFileRoute } from '@tanstack/react-router'
import { LanguagesCards } from '@/components/admin/settings/language/languages-cards'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { adminPageHead } from '@/lib/client/admin-head'
import { useCloudEnabled } from '@/lib/client/hooks/use-root-context'
import { languageSettingsQuery } from '@/lib/client/queries/language-settings'
import { seedAdminAreas } from '@/lib/shared/i18n'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'

/** Settings > Languages: the languages offered, what is translated into them, and the glossary. */
export const Route = createFileRoute('/admin/settings/languages')({
  head: adminPageHead('Languages settings'),
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/languages')
    await context.queryClient.ensureQueryData(languageSettingsQuery())
    return seedAdminAreas(context.personLocale, 'languageSettings')
  },
  component: LanguagesSettingsPage,
})

function LanguagesSettingsPage() {
  return (
    <SettingsPage page="/admin/settings/languages">
      <PlanFeatureNotice />
      <LanguagesCards />
    </SettingsPage>
  )
}

/**
 * The paused notice. The plan billing check lives in this route rather than a
 * shared module, so without plan billing the page loads no extra chunk.
 */
const PlanFeatureNoticeBody = lazy(
  () => import('@/components/admin/settings/plan-feature-notice-body')
)

function PlanFeatureNotice() {
  if (!useCloudEnabled()) return null
  return (
    <Suspense fallback={null}>
      <PlanFeatureNoticeBody feature="aiArticleTranslation" />
    </Suspense>
  )
}
