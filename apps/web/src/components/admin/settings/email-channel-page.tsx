import { FormattedMessage, useIntl } from 'react-intl'
import { useState } from 'react'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { settingsQueries } from '@/lib/client/queries/settings'
import { channelSettingsQueries } from '@/lib/client/queries/channel-settings'
import {
  useUpdateSpamAiClassifier,
  useUpdateSpamFilterConfig,
} from '@/lib/client/mutations/settings'
import { useUpdateEmailAutoAck } from '@/lib/client/mutations/channel-settings'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { moduleCrumb } from '@/components/admin/settings/settings-nav-sections'
import { SettingsCard, AllEmailsLink } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { LocalDate, NUMERIC_DATE_TIME } from '@/components/ui/local-date'
import { TrustedSendersCard } from '@/components/admin/settings/trusted-senders-card'
import { SupportInboxSettings } from '@/components/admin/channels/email-channel-settings'
import { useHasPermission } from '@/lib/client/hooks/use-root-context'
import { EMAIL_SENDING_PERMISSION } from '@/lib/shared/email-sending-permissions'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { settingsPageTitle } from '@/lib/shared/settings-pages'

/** The Support module's crumb, named as the settings nav names it. */
const supportCrumb = moduleCrumb('/admin/settings/support')

/** Rows of email activity shown before "View all activity". */
const ACTIVITY_PREVIEW_ROWS = 5

export function EmailChannelPage() {
  const intl = useIntl()
  const canManageSending = useHasPermission(EMAIL_SENDING_PERMISSION)
  // The spam filter and trusted senders are read and saved with
  // settings.manage, which channel_account.manage does not imply.
  const canManageSpamFilter = useHasPermission(PERMISSIONS.SETTINGS_MANAGE)
  return (
    <SettingsPage
      page="/admin/settings/channels/email"
      description={intl.formatMessage({
        id: 'admin.settings.channelPages.email.turnEmailToYour',
        defaultMessage:
          'Turn email to your support address into conversations, and choose where replies come from.',
      })}
      crumbs={[
        {
          ...supportCrumb,
          label: settingsPageTitle(intl, supportCrumb.to, supportCrumb.label),
        },
        {
          label: settingsPageTitle(intl, '/admin/settings/channels', 'Channels'),
          to: '/admin/settings/channels',
        },
      ]}
    >
      <SupportInboxSettings canManageSending={canManageSending} />
      {canManageSpamFilter && <AiSpamFilterCard />}
      {canManageSpamFilter && <TrustedSendersSection />}
      <AutoAckCard />
      <EmailActivityCard />
    </SettingsPage>
  )
}

function AiSpamFilterCard() {
  const intl = useIntl()
  const query = useQuery(settingsQueries.spamFilterConfig())
  const update = useUpdateSpamAiClassifier()
  const enabled = update.isPending ? update.variables : (query.data?.aiClassifier ?? false)
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channelPages.email.spamFilter',
        defaultMessage: 'Spam filter',
      })}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.channelPages.email.aiSpamFilter',
            defaultMessage: 'AI spam filter',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.channelPages.email.movesObviousSpamIn',
            defaultMessage:
              'Moves obvious spam in new email and Messenger conversations to Spam. Filed spam is deleted after 30 days.',
          })}
          htmlFor="ai-spam-filter"
          control={
            <Switch
              id="ai-spam-filter"
              checked={enabled}
              disabled={query.isLoading}
              onCheckedChange={(checked) => update.mutate(checked)}
            />
          }
        />
      </SettingRows>
    </SettingsCard>
  )
}

function AutoAckCard() {
  const intl = useIntl()
  const query = useQuery(channelSettingsQueries.emailAutoAck())
  const update = useUpdateEmailAutoAck()
  const enabled = update.isPending ? update.variables : (query.data?.enabled ?? false)
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channelPages.email.autoAcknowledgement',
        defaultMessage: 'Auto-acknowledgement',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.channelPages.email.sendAShortConfirmation',
        defaultMessage: 'Send a short confirmation when a new inbound email opens a conversation.',
      })}
      action={<AllEmailsLink group="support" />}
    >
      <SettingRows>
        <SettingRow
          label={intl.formatMessage({
            id: 'admin.settings.channelPages.email.acknowledgeNewInboundMail',
            defaultMessage: 'Acknowledge new inbound mail',
          })}
          description={intl.formatMessage({
            id: 'admin.settings.channelPages.email.neverSentInReply',
            defaultMessage:
              'Never sent in reply to automated mail, mailing lists, or our own addresses.',
          })}
          htmlFor="email-auto-ack"
          control={
            <Switch
              id="email-auto-ack"
              checked={enabled}
              disabled={query.isLoading}
              onCheckedChange={(checked) => update.mutate(checked)}
            />
          }
        />
      </SettingRows>
    </SettingsCard>
  )
}

function EmailActivityCard() {
  const intl = useIntl()
  const query = useQuery(channelSettingsQueries.emailActivity())
  const [showAll, setShowAll] = useState(false)
  const all = query.data ?? []
  const rows = showAll ? all : all.slice(0, ACTIVITY_PREVIEW_ROWS)
  return (
    <SettingsCard
      title={intl.formatMessage({
        id: 'admin.settings.channelPages.email.emailActivity',
        defaultMessage: 'Email activity',
      })}
      description={intl.formatMessage({
        id: 'admin.settings.channelPages.email.recentSentAndReceived',
        defaultMessage: 'Recent sent and received mail on this workspace.',
      })}
      action={
        all.length > ACTIVITY_PREVIEW_ROWS ? (
          <Button variant="ghost" size="sm" onClick={() => setShowAll((v) => !v)}>
            {showAll
              ? intl.formatMessage({
                  id: 'admin.settings.channelPages.email.showLess',
                  defaultMessage: 'Show less',
                })
              : intl.formatMessage({
                  id: 'admin.settings.channelPages.email.viewAll',
                  defaultMessage: 'View all activity',
                })}
          </Button>
        ) : undefined
      }
      flush={all.length > 0}
    >
      {all.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          <FormattedMessage
            id="admin.settings.channelPages.email.noEmailRecordedYet"
            defaultMessage="No email recorded yet."
          />
        </p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border/50 text-start text-[13px] text-muted-foreground">
              <th className="px-4 py-2 font-normal sm:px-6">
                <FormattedMessage
                  id="admin.settings.channelPages.email.message"
                  defaultMessage="Message"
                />
              </th>
              <th className="py-2 font-normal">
                <FormattedMessage
                  id="admin.settings.channelPages.email.status"
                  defaultMessage="Status"
                />
              </th>
              <th className="px-4 py-2 text-end font-normal sm:px-6">
                <FormattedMessage
                  id="admin.settings.channelPages.email.time"
                  defaultMessage="Time"
                />
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {rows.map((row) => (
              <tr key={row.id}>
                <td className="px-4 py-2.5 sm:px-6">
                  <FormattedMessage
                    id="admin.settings.channelPages.email.direction"
                    defaultMessage="{direction, select, inbound {Inbound} outbound {Outbound} other {{direction}}}"
                    values={{ direction: row.direction }}
                  />
                  <span className="text-muted-foreground"> · </span>
                  {/* The kind of email as the log records it. */}
                  <span dir="ltr">{row.emailType}</span>
                </td>
                <td className="py-2.5">
                  <FormattedMessage
                    id="admin.settings.channelPages.email.logStatus"
                    defaultMessage="{status, select, sent {Sent} failed {Failed} skipped {Skipped} received {Received} rejected {Rejected} bounced {Bounced} complaint {Complaint} other {{status}}}"
                    values={{ status: row.status }}
                  />
                </td>
                <td className="px-4 py-2.5 text-end text-muted-foreground sm:px-6">
                  <LocalDate date={row.createdAt} options={NUMERIC_DATE_TIME} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </SettingsCard>
  )
}

function TrustedSendersSection() {
  const spamFilterQuery = useSuspenseQuery(settingsQueries.spamFilterConfig())
  const updateSpamFilterConfig = useUpdateSpamFilterConfig()
  return (
    <TrustedSendersCard
      entries={spamFilterQuery.data.trustedSenders}
      onSave={async (trustedSenders) => {
        await updateSpamFilterConfig.mutateAsync({ trustedSenders })
      }}
    />
  )
}
