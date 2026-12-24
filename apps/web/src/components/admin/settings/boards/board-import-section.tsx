import { FormattedMessage, useIntl } from 'react-intl'
import { Link } from '@tanstack/react-router'
import { Button } from '@/components/ui/button'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'

// boardId is unused for now: the hub's uploader doesn't yet accept a
// preselected board via URL. Kept on the props contract so the wizard can
// wire it through without touching this call site again.
interface BoardImportSectionProps {
  boardId: string
}

/** Deep link into the Imports & exports hub, where imports run. */
export function BoardImportSection(_props: BoardImportSectionProps) {
  const intl = useIntl()
  return (
    <SettingRows>
      <SettingRow
        label={intl.formatMessage({
          id: 'admin.settings.channels.boardImport.label',
          defaultMessage: 'Import posts',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.channels.boardImport.description',
          defaultMessage: 'Bring posts into this board from a CSV file.',
        })}
        control={
          <Button asChild variant="outline" size="sm">
            <Link to="/admin/settings/imports">
              <FormattedMessage
                id="admin.settings.channels.boardImport.goToImports"
                defaultMessage="Go to Imports & exports"
              />
            </Link>
          </Button>
        }
      />
    </SettingRows>
  )
}
