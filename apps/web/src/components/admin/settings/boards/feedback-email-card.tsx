/**
 * Feedback's email (comments, status changes and mentions on posts people
 * follow) has no settings of its own; this card only says which address it
 * comes from, as the Changelog and Status pages do.
 */
import { useIntl } from 'react-intl'
import { SettingsCard, AllEmailsLink } from '@/components/admin/settings/settings-card'
import { SettingRows } from '@/components/admin/settings/setting-row'
import { SurfaceSenderRow, useSurfaceSender } from '@/components/admin/channels/surface-sender-row'

export function FeedbackEmailCard() {
  const intl = useIntl()
  if (!useSurfaceSender('feedback')) return null
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channels.feedbackEmail.title',
        defaultMessage: 'Email',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.channels.feedbackEmail.description',
        defaultMessage: 'Updates to people who follow a post.',
      })}
      action={<AllEmailsLink group="feedback" />}
    >
      <SettingRows>
        <SurfaceSenderRow surface="feedback" />
      </SettingRows>
    </SettingsCard>
  )
}
