import { useIntl } from 'react-intl'
import { useQuery } from '@tanstack/react-query'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { channelSettingsQueries } from '@/lib/client/queries/channel-settings'

function TransportValue({ children }: { children: string }) {
  return <span className="text-sm">{children}</span>
}

/** The provider's product name; a server with none prints mail to its log. */
const OUTBOUND_LABEL = {
  ses: 'Amazon SES',
  smtp: 'SMTP',
  resend: 'Resend',
  console: null,
} as const

/**
 * Read-only env probe: outbound provider, from-address, inbound domain. Shown
 * only where the server is the workspace's own: on one shared by many
 * workspaces these describe the platform, which is not theirs to set up.
 */
export function EmailTransportCard() {
  const intl = useIntl()
  const { data } = useQuery(channelSettingsQueries.emailStatus())

  if (!data?.ownServer) return null

  const notConfigured = intl.formatMessage({
    id: 'admin.settings.domains.sending.emailTransportCard.notConfigured',
    defaultMessage: 'Not configured',
  })
  const outboundLabel = OUTBOUND_LABEL[data.provider] ?? notConfigured

  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.domains.sending.emailTransportCard.transport',
        defaultMessage: 'Transport',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.domains.sending.emailTransportCard.howThisServerSends',
        defaultMessage: 'How this server sends and receives email.',
      })}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.domains.sending.emailTransportCard.outboundEmail',
            defaultMessage: 'Outbound email',
          })}
          control={<TransportValue>{outboundLabel}</TransportValue>}
        />
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.domains.sending.emailTransportCard.fromAddress',
            defaultMessage: 'From address',
          })}
          control={
            <TransportValue>
              {data.fromAddress ??
                intl.formatMessage({
                  id: 'admin.settings.domains.sending.emailTransportCard.notSet',
                  defaultMessage: 'Not set',
                })}
            </TransportValue>
          }
        />
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.domains.sending.emailTransportCard.inboundReplies',
            defaultMessage: 'Inbound replies',
          })}
          control={
            <TransportValue>
              {data.inboundConfigured
                ? (data.inboundDomain ??
                  intl.formatMessage({
                    id: 'admin.settings.domains.sending.emailTransportCard.configured',
                    defaultMessage: 'Configured',
                  }))
                : notConfigured}
            </TransportValue>
          }
        />
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.domains.sending.emailTransportCard.customSendingDomains',
            defaultMessage: 'Custom sending domains',
          })}
          control={
            <TransportValue>
              {data.customDomains === 'available'
                ? intl.formatMessage({
                    id: 'admin.settings.domains.sending.emailTransportCard.available',
                    defaultMessage: 'Available',
                  })
                : intl.formatMessage({
                    id: 'admin.settings.domains.sending.emailTransportCard.notAvailable',
                    defaultMessage: 'Not available',
                  })}
            </TransportValue>
          }
        />
      </SettingRows>
    </SettingsCard>
  )
}
