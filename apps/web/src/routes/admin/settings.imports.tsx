import { createFileRoute } from '@tanstack/react-router'
import { assertSettingsPageAccess } from '@/lib/shared/settings-page-access'
import { isAdmin } from '@/lib/shared/roles'
import { ImportsHubPage } from '@/components/admin/settings/imports/imports-hub-page'
import { canExportWorkspace } from '@/lib/shared/workspace-export-access'
import { adminQueries } from '@/lib/client/queries/admin'
import { settingsQueries } from '@/lib/client/queries/settings'
import { readBatch } from '@/lib/client/queries/read-batch'
import { warmQuery } from '@/lib/client/queries/warm-query'
import { adminPageHead } from '@/lib/client/admin-head'
import { seedAdminAreas } from '@/lib/shared/i18n'

/**
 * Data > Imports & exports (§I1). Admin-only, no feature flag — importing
 * and exporting your own data is core self-hosted functionality, not an
 * experimental surface.
 */
export const Route = createFileRoute('/admin/settings/imports')({
  head: adminPageHead('Imports settings'),
  loader: async ({ context }) => {
    assertSettingsPageAccess(context.permissions, '/admin/settings/imports')
    const { ensureBillingCatalogue } = await import('@/lib/client/queries/billing')
    const ensure = readBatch(context.queryClient)
    await Promise.all([
      ensureBillingCatalogue(context.queryClient, context.billingEnabled),
      // The CSV import's board picker, warmed so it is in the document.
      warmQuery(ensure, adminQueries.boardsForSettings()),
      // Only preload the histories the current teammate may read.
      canExportWorkspace(context.permissions ?? [])
        ? warmQuery(ensure, settingsQueries.exportRuns())
        : undefined,
      isAdmin(context.principal?.role)
        ? warmQuery(ensure, settingsQueries.importRuns())
        : undefined,
    ])
    return seedAdminAreas(context.personLocale, 'adminImportSettings')
  },
  component: ImportsHubPage,
})
