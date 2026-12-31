import { useIntl } from 'react-intl'
import { useQuery, useSuspenseQuery } from '@tanstack/react-query'
import { ChatBubbleLeftRightIcon, EnvelopeIcon } from '@heroicons/react/24/solid'
import { GitHubIcon } from '@/components/icons/integration-icons'
import type { FeatureFlags } from '@/lib/shared/types/settings'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { RowIcon, SettingsList, SettingsListRow } from '@/components/admin/settings/settings-list'
import { StateBadge } from '@/components/shared/state-badge'
import { settingsQueries } from '@/lib/client/queries/settings'
import { channelSettingsQueries } from '@/lib/client/queries/channel-settings'
import { githubChannelStatusQuery } from '@/integrations/github/ui/github-channel-status-query'
import {
  isPortalSupportSurfaceEnabled,
  isWidgetMessengerEnabled,
} from '@/lib/shared/support-surfaces'
import { useWorkspaceSettings } from '@/lib/client/hooks/use-root-context'
import { useCanOpenSettingsPage } from '@/lib/client/hooks/use-permission'
import { SectionDomainSettingsCard } from '@/components/admin/settings/section-domain-card'

// The hub's GitHub row may be up to a minute old, like its email row.
const HUB_STATUS_STALE_MS = 60_000

export function ChannelsHubPage() {
  const intl = useIntl()
  const settings = useWorkspaceSettings()
  const flags = settings?.featureFlags as FeatureFlags | undefined
  const widget = useSuspenseQuery(settingsQueries.widgetConfig())
  const portal = useSuspenseQuery(settingsQueries.portalConfig())
  const emailStatusQuery = useQuery(channelSettingsQueries.emailStatus())
  const githubStatusQuery = useQuery({
    ...githubChannelStatusQuery(),
    staleTime: HUB_STATUS_STALE_MS,
  })
  const channelName = (channel: 'messenger' | 'email' | 'github') =>
    intl.formatMessage(
      {
        id: 'admin.settings.channelPages.hub.channel',
        defaultMessage: '{channel, select, messenger {Messenger} email {Email} other {GitHub}}',
      },
      { channel }
    )
  // Each channel's page has its own gate; a row shows only to whom it opens.
  const canOpenEmail = useCanOpenSettingsPage('/admin/settings/channels/email')
  const canOpenGitHub = useCanOpenSettingsPage('/admin/settings/channels/github')
  const portalSupportOn = isPortalSupportSurfaceEnabled(flags, portal.data)
  const messengerOn = isWidgetMessengerEnabled(flags, widget.data) || portalSupportOn
  const emailSubtitle =
    emailStatusQuery.data?.inboundDomain ??
    intl.formatMessage({
      id: 'admin.settings.channelPages.hub.addInboundRoute',
      defaultMessage: 'Add an inbound route',
    })
  const githubStatus = githubStatusQuery.data
  const githubAttention =
    !!githubStatus?.connected &&
    (!!githubStatus.lastError ||
      githubStatus.status !== 'active' ||
      (githubStatus.inboxEnabled && !githubStatus.hasToken))
  const githubSubtitle =
    githubStatus?.connected && githubStatus.repo && (githubStatus.inboxEnabled || githubAttention)
      ? githubStatus.repo
      : intl.formatMessage({
          id: 'admin.settings.channelPages.hub.issuesAsConversations',
          defaultMessage: 'Issues as conversations',
        })

  return (
    <SettingsPage page="/admin/settings/channels">
      <SettingsCard flush>
        <SettingsList>
          <SettingsListRow
            to="/admin/settings/channels/messenger"
            leading={<RowIcon icon={ChatBubbleLeftRightIcon} />}
            title={channelName('messenger')}
            meta={intl.formatMessage({
              id: 'admin.settings.channelPages.hub.widgetAndPortal',
              defaultMessage: 'Widget and portal',
            })}
            badges={messengerOn ? undefined : <StateBadge state="off" />}
          />
          {canOpenEmail && (
            <SettingsListRow
              to="/admin/settings/channels/email"
              leading={<RowIcon icon={EnvelopeIcon} />}
              title={channelName('email')}
              meta={emailSubtitle}
            />
          )}
          {canOpenGitHub && (
            <SettingsListRow
              to="/admin/settings/channels/github"
              leading={<RowIcon icon={GitHubIcon} />}
              title={channelName('github')}
              meta={githubSubtitle}
              badges={githubAttention ? <StateBadge state="attention" /> : undefined}
            />
          )}
        </SettingsList>
      </SettingsCard>

      {portalSupportOn && <SectionDomainSettingsCard section="support" />}
    </SettingsPage>
  )
}
