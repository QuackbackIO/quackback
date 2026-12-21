import { FormattedMessage, useIntl } from 'react-intl'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { Label } from '@/components/ui/label'
import { SettingRows } from '@/components/admin/settings/setting-row'
import { SectionDomainSettingsRow } from '@/components/admin/settings/section-domain-card'
import { Input } from '@/components/ui/input'
import type { StatusSettings } from '@/lib/shared/status-settings'

interface StatusGeneralCardProps {
  settings: StatusSettings
  onChange: (patch: Partial<StatusSettings>) => void
  /** Flush any debounced text save immediately (input blur). */
  onFlushText?: () => void
}

export function StatusGeneralCard({ settings, onChange, onFlushText }: StatusGeneralCardProps) {
  const intl = useIntl()
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.statusPage.general.title',
        defaultMessage: 'Page',
      })}
    >
      <SettingRows>
        <div className="space-y-2 pb-4">
          <Label htmlFor="status-description" className="text-sm font-medium">
            <FormattedMessage
              id="admin.settings.statusPage.general.description"
              defaultMessage="Description"
            />
          </Label>
          {/* Not disabled while a save is pending: debounced saves fire mid-typing
            and a disabled input would drop keystrokes. */}
          <Input
            id="status-description"
            value={settings.pageDescription ?? ''}
            onChange={(e) => onChange({ pageDescription: e.target.value || null })}
            onBlur={onFlushText}
            dir="auto"
            className="typed-field"
            placeholder={intl.formatMessage({
              id: 'admin.settings.statusPage.general.descriptionPlaceholder',
              defaultMessage:
                'Live status for our services. Subscribe to get notified about incidents.',
            })}
            maxLength={500}
          />
        </div>
        <div className="pt-4">
          <SectionDomainSettingsRow section="status" />
        </div>
      </SettingRows>
    </SettingsCard>
  )
}
