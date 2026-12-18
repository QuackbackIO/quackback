import { FormattedMessage, useIntl } from 'react-intl'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { VisibilityTiles } from '@/components/admin/settings/visibility-tiles'
import { SegmentMultiSelect } from '@/components/admin/segments/segment-multi-select'
import { useSegments } from '@/lib/client/hooks/use-segments-queries'
import type { StatusAudience, StatusSettings } from '@/lib/shared/status-settings'

interface StatusVisibilityCardProps {
  settings: StatusSettings
  onChange: (patch: Partial<StatusSettings>) => void
  disabled?: boolean
}

export function StatusVisibilityCard({ settings, onChange, disabled }: StatusVisibilityCardProps) {
  const intl = useIntl()
  const segmentsQuery = useSegments()
  const options: Array<{ value: StatusAudience; title: string; description: string }> = [
    {
      value: 'public',
      title: intl.formatMessage({
        id: 'admin.settings.statusPage.visibility.everyone',
        defaultMessage: 'Everyone',
      }),
      description: intl.formatMessage({
        id: 'admin.settings.statusPage.visibility.everyoneDescription',
        defaultMessage: 'Anyone who can reach your portal, with an RSS feed',
      }),
    },
    {
      value: 'authenticated',
      title: intl.formatMessage({
        id: 'admin.settings.statusPage.visibility.signedIn',
        defaultMessage: 'Signed-in users',
      }),
      description: intl.formatMessage({
        id: 'admin.settings.statusPage.visibility.signedInDescription',
        defaultMessage: 'Only users signed in to your portal',
      }),
    },
    {
      value: 'segments',
      title: intl.formatMessage({
        id: 'admin.settings.statusPage.visibility.segments',
        defaultMessage: 'Specific segments',
      }),
      description: intl.formatMessage({
        id: 'admin.settings.statusPage.visibility.segmentsDescription',
        defaultMessage: 'Only signed-in users in the segments you choose',
      }),
    },
  ]

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.statusPage.visibility.title',
        defaultMessage: 'Visibility',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.statusPage.visibility.description',
        defaultMessage: 'Who can view the status page.',
      })}
    >
      <div className="space-y-3">
        <VisibilityTiles
          name="status-audience"
          value={settings.audience}
          onChange={(audience) => onChange({ audience })}
          options={options}
          threeAcross
          disabled={disabled}
        />
        {settings.audience === 'segments' &&
          (segmentsQuery.isLoading ? (
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.statusPage.visibility.loadingSegments"
                defaultMessage="Loading segments…"
              />
            </p>
          ) : (
            <SegmentMultiSelect
              segments={segmentsQuery.data ?? []}
              value={settings.allowedSegmentIds}
              onChange={(next) => onChange({ allowedSegmentIds: next })}
              disabled={disabled}
              ariaLabel={intl.formatMessage({
                id: 'admin.settings.statusPage.visibility.segmentsLabel',
                defaultMessage: 'Segments that can see the status page',
              })}
            />
          ))}
      </div>
    </SettingsCard>
  )
}
