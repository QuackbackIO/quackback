import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { createFileRoute, redirect } from '@tanstack/react-router'
import { isProductEnabled } from '@/lib/shared/types/settings'
import { OfficeHoursPage } from '@/components/admin/settings/office-hours/office-hours-page'
import { officeHoursQuery } from '@/components/admin/settings/office-hours/office-hours-query'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

export const Route = createFileRoute('/admin/settings/office-hours')({
  head: adminPageHead('Office hours settings'),
  beforeLoad: ({ context }) => {
    if (!isProductEnabled(context.settings?.featureFlags, 'support')) {
      throw redirect({ to: '/admin/settings/general' })
    }
  },
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/office-hours')
    await context.queryClient.ensureQueryData(officeHoursQuery)
    return seedAdminAreas(context.personLocale, 'adminSupportHours')
  },
  component: OfficeHoursPage,
})
