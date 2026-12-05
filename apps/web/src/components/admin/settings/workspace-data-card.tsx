import { useIntl, FormattedMessage } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { ArrowRightIcon } from '@heroicons/react/16/solid'
import { Button } from '@/components/ui/button'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { SettingsCard } from '@/components/admin/settings/settings-card'

/** Export lives on Imports & exports; this row points there. */
export function WorkspaceDataCard() {
  const intl = useIntl()
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.workspace.workspaceDataCard.data',
        defaultMessage: 'Data',
      })}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.workspace.workspaceDataCard.exportWorkspaceData',
            defaultMessage: 'Export workspace data',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.workspace.workspaceDataCard.downloadsStayInThis',
            defaultMessage: 'Downloads stay in this workspace. They never include platform keys.',
          })}
          control={
            <Button variant="outline" size="sm" asChild>
              <Link to="/admin/settings/imports">
                <ArrowRightIcon className="rtl:-scale-x-100 size-4" />
                <FormattedMessage
                  id="admin.shell.settingsNav.imports"
                  defaultMessage="Imports & exports"
                />
              </Link>
            </Button>
          }
        />
      </SettingRows>
    </SettingsCard>
  )
}
