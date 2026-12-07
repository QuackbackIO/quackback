import { useIntl } from 'react-intl'
import { SettingsCard, AllEmailsLink } from '@/components/admin/settings/settings-card'
import { Switch } from '@/components/ui/switch'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import type { StatusSettings } from '@/lib/shared/status-settings'
import { SurfaceSenderRow } from '@/components/admin/channels/surface-sender-row'

interface StatusNotificationsCardProps {
  settings: StatusSettings
  onChange: (patch: Partial<StatusSettings>) => void
  disabled?: boolean
}

export function StatusNotificationsCard({
  settings,
  onChange,
  disabled,
}: StatusNotificationsCardProps) {
  const intl = useIntl()
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.statusPage.notifications.title',
        defaultMessage: 'Emails',
      })}
      action={<AllEmailsLink group="status" />}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.statusPage.notifications.label',
            defaultMessage: 'Email notifications',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.statusPage.notifications.description',
            defaultMessage:
              'Email subscribers when an incident is published or maintenance is scheduled',
          })}
          htmlFor="status-emails"
          control={
            <Switch
              id="status-emails"
              checked={!settings.emailsDisabled}
              onCheckedChange={(checked) => onChange({ emailsDisabled: !checked })}
              disabled={disabled}
            />
          }
        />
        <SurfaceSenderRow surface="status" />
      </SettingRows>
    </SettingsCard>
  )
}
