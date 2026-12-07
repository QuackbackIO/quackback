import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { toast } from 'sonner'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { Button } from '@/components/ui/button'
import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { useClearStatusHistory } from '@/lib/client/mutations/status'

/**
 * "Clear incident history" (Status Product Spec §8): hard-deletes resolved
 * incidents/maintenance and the uptime history, keeping components and any
 * still-open incident. Guarded by a confirm dialog.
 */
export function StatusDangerCard() {
  const [confirmOpen, setConfirmOpen] = useState(false)
  const intl = useIntl()
  const clearHistory = useClearStatusHistory()

  const handleConfirm = async () => {
    try {
      const result = await clearHistory.mutateAsync()
      toast.success(
        intl.formatMessage(
          {
            id: 'admin.settings.statusPage.danger.cleared',
            defaultMessage:
              '{count, plural, one {Cleared # resolved incident and uptime history.} other {Cleared # resolved incidents and uptime history.}}',
          },
          { count: result.incidents }
        )
      )
      setConfirmOpen(false)
    } catch {
      toast.error(
        intl.formatMessage({
          id: 'admin.settings.statusPage.danger.clearFailed',
          defaultMessage: 'Could not clear history. Please try again.',
        })
      )
    }
  }

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.statusPage.danger.title',
        defaultMessage: 'Danger zone',
      })}
      variant="danger"
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.statusPage.danger.clearLabel',
            defaultMessage: 'Clear incident history',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.statusPage.danger.clearDescription',
            defaultMessage: 'Deletes resolved incidents, their updates and uptime history',
          })}
          control={
            <Button variant="outline-destructive" size="sm" onClick={() => setConfirmOpen(true)}>
              <FormattedMessage
                id="admin.settings.statusPage.danger.clearButton"
                defaultMessage="Clear history"
              />
            </Button>
          }
        />
      </SettingRows>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={intl.formatMessage({
          id: 'admin.settings.statusPage.danger.confirmTitle',
          defaultMessage: 'Delete incident history?',
        })}
        description={intl.formatMessage({
          id: 'admin.settings.statusPage.danger.confirmDescription',
          defaultMessage:
            'This permanently deletes every resolved incident, its updates, and all uptime history. Your components and any open incident are kept. This cannot be undone.',
        })}
        confirmLabel={intl.formatMessage({
          id: 'admin.settings.statusPage.danger.confirmButton',
          defaultMessage: 'Delete incident history',
        })}
        variant="destructive"
        isPending={clearHistory.isPending}
        onConfirm={handleConfirm}
      />
    </SettingsCard>
  )
}
