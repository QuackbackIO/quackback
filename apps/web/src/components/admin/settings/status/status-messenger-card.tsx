import { useIntl } from 'react-intl'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { VisibilityTiles } from '@/components/admin/settings/visibility-tiles'
import type { StatusMessengerBanner, StatusSettings } from '@/lib/shared/status-settings'

interface StatusMessengerCardProps {
  settings: StatusSettings
  onChange: (patch: Partial<StatusSettings>) => void
  disabled?: boolean
}

/** Which active items the banner on the messenger's home shows. */
export function StatusMessengerCard({ settings, onChange, disabled }: StatusMessengerCardProps) {
  const intl = useIntl()
  const options: Array<{ value: StatusMessengerBanner; title: string; description: string }> = [
    {
      value: 'all',
      title: intl.formatMessage({
        id: 'admin.settings.status.messengerBanner.all.title',
        defaultMessage: 'All incidents',
      }),
      description: intl.formatMessage({
        id: 'admin.settings.status.messengerBanner.all.description',
        defaultMessage: 'Every incident, and maintenance while it is in progress',
      }),
    },
    {
      value: 'major_critical',
      title: intl.formatMessage({
        id: 'admin.settings.status.messengerBanner.majorCritical.title',
        defaultMessage: 'Major and critical only',
      }),
      description: intl.formatMessage({
        id: 'admin.settings.status.messengerBanner.majorCritical.description',
        defaultMessage: 'Only incidents with major or critical impact',
      }),
    },
    {
      value: 'off',
      title: intl.formatMessage({
        id: 'admin.settings.status.messengerBanner.off.title',
        defaultMessage: 'Off',
      }),
      description: intl.formatMessage({
        id: 'admin.settings.status.messengerBanner.off.description',
        defaultMessage: 'Never show the banner',
      }),
    },
  ]

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.status.messengerBanner.title',
        defaultMessage: 'Messenger banner',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.status.messengerBanner.description',
        defaultMessage: 'What the messenger home shows visitors while something is wrong.',
      })}
    >
      <VisibilityTiles
        name="status-messenger-banner"
        value={settings.messengerBanner}
        onChange={(messengerBanner) => onChange({ messengerBanner })}
        options={options}
        threeAcross
        disabled={disabled}
      />
    </SettingsCard>
  )
}
