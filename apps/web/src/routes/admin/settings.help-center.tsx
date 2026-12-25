import { useIntl } from 'react-intl'
import { lazy, Suspense } from 'react'
import { useCloudEnabled } from '@/lib/client/hooks/use-root-context'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { createFileRoute, useNavigate, redirect } from '@tanstack/react-router'
import { useSuspenseQuery } from '@tanstack/react-query'
import { z } from 'zod'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import type { PlanNoticeFeature } from '@/components/admin/settings/plan-feature-notice-body'
import { HomepageCard } from '@/components/admin/settings/help-center/homepage-card'
import { HeaderLinksCard } from '@/components/admin/settings/help-center/header-links-card'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { DomainTab } from '@/components/admin/settings/help-center/domain-tab'
import { settingsQueries } from '@/lib/client/queries/settings'
import { readBatch } from '@/lib/client/queries/read-batch'
import { settingsTextsQueries } from '@/lib/client/queries/settings-texts'
import { isProductEnabled, type HelpCenterConfig } from '@/lib/shared/types/settings'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

/**
 * Split by concern, matching the Access & Security page's `?tab=` pattern:
 *  - `general`  the homepage's texts and the header links
 *  - `domain`   the custom domain and search engine indexing, also opened by
 *               its name in older links, `domains-languages`
 */
export const searchSchema = z.object({
  tab: z
    .enum(['general', 'domain', 'domains-languages'])
    .transform((tab) => (tab === 'domains-languages' ? 'domain' : tab))
    .optional()
    .catch(undefined),
})

export const Route = createFileRoute('/admin/settings/help-center')({
  head: adminPageHead('Help center settings'),
  validateSearch: searchSchema,
  beforeLoad: ({ context }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'helpCenter')) {
      throw redirect({ to: '/admin/settings/general' })
    }
  },
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/help-center')

    const ensure = readBatch(context.queryClient)
    await Promise.all([
      ensure(settingsQueries.helpCenterConfig()),
      ensure(settingsTextsQueries.helpCenter()),
    ])
    return seedAdminAreas(
      context.personLocale,
      'adminChannelSettings',
      'adminDomainSettings',
      'languageSettings'
    )
  },
  component: HelpCenterSettingsRoute,
})

function HelpCenterSettingsRoute() {
  return <HelpCenterSettingsPage />
}

function HelpCenterSettingsPage() {
  const intl = useIntl()
  const navigate = useNavigate()
  const search = Route.useSearch()
  const tab = search.tab ?? 'general'
  const helpCenterConfigQuery = useSuspenseQuery(settingsQueries.helpCenterConfig())
  const config = helpCenterConfigQuery.data as HelpCenterConfig

  return (
    <SettingsPage page="/admin/settings/help-center">
      <PlanFeatureNotice feature="aiArticleTranslation" />
      <Tabs
        value={tab}
        onValueChange={(next) => {
          void navigate({
            to: '/admin/settings/help-center',
            search: (prev) => ({ ...prev, tab: next as 'general' | 'domain' }),
            replace: true,
          })
        }}
        variant="line"
        className="space-y-6"
      >
        <TabsList>
          <TabsTrigger value="general">
            {intl.formatMessage({
              id: 'admin.settings.channels.helpCenterPage.tabGeneral',
              defaultMessage: 'General',
            })}
          </TabsTrigger>
          <TabsTrigger value="domain">
            {intl.formatMessage({
              id: 'admin.settings.channels.helpCenterPage.tabDomain',
              defaultMessage: 'Domain',
            })}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="general" className="space-y-6">
          <HomepageCard config={config} />

          <HeaderLinksCard links={config.headerLinks ?? []} />
        </TabsContent>

        <TabsContent value="domain">
          <DomainTab config={config} />
        </TabsContent>
      </Tabs>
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

function PlanFeatureNotice({ feature }: { feature: PlanNoticeFeature }) {
  if (!useCloudEnabled()) return null
  return (
    <Suspense fallback={null}>
      <PlanFeatureNoticeBody feature={feature} />
    </Suspense>
  )
}
