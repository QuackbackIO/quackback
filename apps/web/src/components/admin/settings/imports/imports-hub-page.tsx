import { useIntl } from 'react-intl'
import { usePermissions, useUserRole } from '@/lib/client/hooks/use-root-context'
import { canExportWorkspace } from '@/lib/shared/workspace-export-access'
import { isAdmin } from '@/lib/shared/roles'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { ImportCsv } from './import-csv'
import { ImportHistoryList } from './import-history-list'
import { ExportWorkspaceAction } from './export-workspace-action'
import { ExportHistoryList } from './export-history-list'

export function ImportsHubPage() {
  const intl = useIntl()
  const mayExport = canExportWorkspace(usePermissions())
  const mayReadImports = isAdmin(useUserRole())
  return (
    <SettingsPage page="/admin/settings/imports" width="wide">
      <SettingsCard
        title={intl.formatMessage({
          id: 'admin.settings.imports.hub.importTitle',
          defaultMessage: 'Import',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.imports.hub.importDescription',
          defaultMessage: 'Import posts from a CSV exported from any tool.',
        })}
      >
        <ImportCsv />
      </SettingsCard>

      {mayExport && (
        <SettingsCard
          title={intl.formatMessage({
            id: 'admin.settings.imports.hub.exportTitle',
            defaultMessage: 'Export workspace data',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.imports.hub.exportDescription',
            defaultMessage: 'Everything as one ZIP. Download links expire after 7 days.',
          })}
          action={<ExportWorkspaceAction />}
          flush
        >
          <ExportHistoryList />
        </SettingsCard>
      )}

      {mayReadImports && (
        <SettingsCard
          title={intl.formatMessage({
            id: 'admin.settings.imports.hub.historyTitle',
            defaultMessage: 'Import history',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.imports.hub.historyDescription',
            defaultMessage: 'Recent import runs and their results.',
          })}
          flush
        >
          <ImportHistoryList />
        </SettingsCard>
      )}
    </SettingsPage>
  )
}
