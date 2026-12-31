import { useIntl } from 'react-intl'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { VisibilityTiles } from '@/components/admin/settings/visibility-tiles'
import type { ChangelogSettings } from '@/lib/shared/changelog-settings'

interface VisibilityCardProps {
  settings: ChangelogSettings
  onChange: (patch: Partial<ChangelogSettings>) => void
  disabled?: boolean
}

export function VisibilityCard({ settings, onChange, disabled }: VisibilityCardProps) {
  const intl = useIntl()
  const options: Array<{ value: ChangelogSettings['audience']; title: string }> = [
    {
      value: 'public',
      title: intl.formatMessage({
        id: 'admin.settings.changelogSettings.visibility.everyone',
        defaultMessage: 'Everyone',
      }),
    },
    {
      value: 'authenticated',
      title: intl.formatMessage({
        id: 'admin.settings.changelogSettings.visibility.signedIn',
        defaultMessage: 'Signed-in users',
      }),
    },
  ]
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.changelogSettings.visibility.title',
        defaultMessage: 'Visibility',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.changelogSettings.visibility.description',
        defaultMessage: 'Who can see the changelog.',
      })}
    >
      <VisibilityTiles
        name="changelog-audience"
        value={settings.audience}
        onChange={(audience) => onChange({ audience })}
        options={options}
        disabled={disabled}
        className="sm:grid-cols-2"
      />
    </SettingsCard>
  )
}
