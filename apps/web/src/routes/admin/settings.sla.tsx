import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { settingsQueries } from '@/lib/client/queries/settings'
import { SlaSettingsPage } from '@/components/admin/settings/sla/sla-settings-page'
import { slaOfficeHoursQuery, slaPoliciesQuery } from '@/components/admin/settings/sla/sla-queries'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

export const Route = createFileRoute('/admin/settings/sla')({
  head: adminPageHead('SLA settings'),
  beforeLoad: ({ context }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'support')) {
      throw redirect({ to: '/admin/settings/general' })
    }
  },
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/sla')
    await Promise.all([
      context.queryClient.ensureQueryData(slaPoliciesQuery),
      context.queryClient.ensureQueryData(settingsQueries.defaultSlaPolicy()),
      // The policies' office-hours note reads these on first paint.
      warmQuery(context.queryClient, slaOfficeHoursQuery),
    ])
    return seedAdminAreas(context.personLocale, 'adminSupportHours')
  },
  component: SlaSettingsPage,
})
