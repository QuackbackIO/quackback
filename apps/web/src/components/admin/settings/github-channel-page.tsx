import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { FormattedMessage, useIntl } from 'react-intl'
import { ExclamationTriangleIcon } from '@heroicons/react/24/solid'
import { ArrowTopRightOnSquareIcon } from '@heroicons/react/24/outline'
import { SettingsPage } from '@/components/admin/settings/settings-page'
import { moduleCrumb } from '@/components/admin/settings/settings-nav-sections'
import { SettingsCard } from '@/components/admin/settings/settings-card'
import { SettingRow, SettingRows } from '@/components/admin/settings/setting-row'
import { Button } from '@/components/ui/button'
import { Switch } from '@/components/ui/switch'
import { TimeAgo } from '@/components/ui/time-ago'
import { GitHubConnectionActions } from '@/integrations/github/ui/github-connection-actions'
import { githubChannelStatusQuery } from '@/integrations/github/ui/github-channel-status-query'
import {
  useSetGitHubInbox,
  useSetGitHubRepositoryInbox,
} from '@/integrations/github/ui/use-github-inbox'
import { GitHubInboundModeControl } from '@/integrations/github/ui/github-inbound-mode'
import type { GitHubChannelRepository } from '@/integrations/github/server/functions'
import { usePermission } from '@/lib/client/hooks/use-permission'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { settingsPageTitle } from '@/lib/shared/settings-pages'

/** The Support module's crumb, named as the settings nav names it. */
const supportCrumb = moduleCrumb('/admin/settings/support')

export function GitHubChannelPage() {
  const intl = useIntl()
  const query = useQuery(githubChannelStatusQuery())
  const setInbox = useSetGitHubInbox()
  // Connecting GitHub and its integration page need integration.manage.
  const canManageIntegration = usePermission(PERMISSIONS.INTEGRATION_MANAGE)
  const status = query.data
  const connected = !!status?.connected
  const repositories = status?.repositories ?? []
  const inboxEnabled = setInbox.isPending ? setInbox.variables : (status?.inboxEnabled ?? false)
  const attention =
    connected &&
    (!!status?.lastError ||
      status?.status !== 'active' ||
      (status?.inboxEnabled && !status?.hasToken))

  return (
    <SettingsPage
      page="/admin/settings/channels/github"
      description={intl.formatMessage({
        id: 'admin.settings.channelPages.github.issuesAsConversations',
        defaultMessage: 'Issues as conversations.',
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
      {attention && status?.lastError && (
        <div className="flex items-start gap-2 rounded-[10px] border border-destructive/30 bg-destructive/5 p-3">
          <ExclamationTriangleIcon className="mt-0.5 size-4 shrink-0 text-destructive" />
          <div className="min-w-0">
            <p className="text-xs font-medium text-destructive">
              <FormattedMessage
                id="admin.settings.channelPages.github.commentsMayNotBe"
                defaultMessage="Comments may not be reaching the inbox"
              />
            </p>
            <p className="mt-0.5 text-xs text-destructive/90">
              {/* The last error as the sync recorded it. */}
              <span dir="auto">{status.lastError}</span>
              {canManageIntegration && (
                <>
                  {' '}
                  <Link
                    to="/admin/settings/integrations/$type"
                    params={{ type: 'github' }}
                    className="font-medium underline"
                  >
                    <FormattedMessage
                      id="admin.settings.channelPages.github.manageIntegration"
                      defaultMessage="Manage integration"
                    />
                  </Link>
                </>
              )}
            </p>
          </div>
        </div>
      )}

      {!connected ? (
        <SettingsCard>
          <div className="flex flex-col items-start gap-4">
            <p className="text-sm">
              <FormattedMessage
                id="admin.settings.channelPages.github.connectAGithubAccount"
                defaultMessage="Connect a GitHub account to bring issues and comments into the inbox as conversations."
              />
            </p>
            {canManageIntegration && (
              <GitHubConnectionActions
                isConnected={false}
                connectLabel={intl.formatMessage({
                  id: 'admin.settings.channelPages.github.connect',
                  defaultMessage: 'Connect GitHub',
                })}
                returnPath="/admin/settings/channels/github"
              />
            )}
            <p className="text-xs text-muted-foreground">
              <FormattedMessage
                id="admin.settings.channelPages.github.oneConnectionPerWorkspace"
                defaultMessage="One connection per workspace, shared with the Feedback tracker integration."
              />
            </p>
          </div>
        </SettingsCard>
      ) : (
        <>
          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.channelPages.github.connection',
              defaultMessage: 'Connection',
            })}
          >
            <SettingRows>
              <SettingRow
                label={
                  status?.repo ??
                  intl.formatMessage({
                    id: 'admin.settings.channelPages.github.noRepository',
                    defaultMessage: 'No repository',
                  })
                }
                description={
                  status?.username
                    ? intl.formatMessage(
                        {
                          id: 'admin.settings.channelPages.github.connectedAs',
                          defaultMessage:
                            'Connected as @{username}, shared with the Feedback tracker',
                        },
                        { username: status.username }
                      )
                    : intl.formatMessage({
                        id: 'admin.settings.channelPages.github.sharedWithTracker',
                        defaultMessage: 'Shared with the Feedback tracker',
                      })
                }
                control={
                  canManageIntegration ? (
                    <Button variant="ghost" size="sm" asChild>
                      <Link to="/admin/settings/integrations/$type" params={{ type: 'github' }}>
                        <FormattedMessage
                          id="admin.settings.channelPages.github.manageIntegration"
                          defaultMessage="Manage integration"
                        />
                        <ArrowTopRightOnSquareIcon className="size-3.5" />
                      </Link>
                    </Button>
                  ) : undefined
                }
              />
            </SettingRows>
          </SettingsCard>

          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.channelPages.github.inbox',
              defaultMessage: 'Inbox',
            })}
          >
            <SettingRows>
              <SettingRow
                label={intl.formatMessage({
                  id: 'admin.settings.channelPages.github.openIssuesAndComments',
                  defaultMessage: 'Open issues and comments in the inbox',
                })}
                description={intl.formatMessage({
                  id: 'admin.settings.channelPages.github.newIssuesStartConversations',
                  defaultMessage:
                    'New issues start conversations. Replies post as public comments on the issue.',
                })}
                htmlFor="github-inbox"
                control={
                  <Switch
                    id="github-inbox"
                    checked={inboxEnabled}
                    disabled={query.isLoading}
                    onCheckedChange={(checked) => setInbox.mutate(checked)}
                  />
                }
              />
            </SettingRows>
          </SettingsCard>

          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.githubChannel.repositoriesTitle',
              defaultMessage: 'Repositories',
            })}
            description={intl.formatMessage({
              id: 'admin.githubChannel.repositoriesDescription',
              defaultMessage:
                'Choose which repositories bring their issues into the inbox, as conversations or as tickets.',
            })}
          >
            {repositories.length === 0 ? (
              <p className="py-3 text-sm text-muted-foreground">
                <FormattedMessage
                  id="admin.githubChannel.noRepositories"
                  defaultMessage="No repositories yet. Add one in the GitHub integration."
                />
              </p>
            ) : (
              <SettingRows>
                {repositories.map((repository) => (
                  <RepositoryInboxRow
                    key={repository.id}
                    repository={repository}
                    inboxEnabled={inboxEnabled}
                  />
                ))}
              </SettingRows>
            )}
          </SettingsCard>

          <SettingsCard
            title={intl.formatMessage({
              id: 'admin.settings.channelPages.github.sync',
              defaultMessage: 'Sync',
            })}
          >
            <SettingRows>
              <SettingRow
                label={intl.formatMessage({
                  id: 'admin.settings.channelPages.github.lastSent',
                  defaultMessage: 'Last sent',
                })}
                control={
                  <SyncTime
                    at={status?.lastOutboundAt}
                    emptyLabel={intl.formatMessage({
                      id: 'admin.settings.channelPages.github.noDeliveriesYet',
                      defaultMessage: 'No deliveries yet',
                    })}
                  />
                }
              />
              <SettingRow
                label={intl.formatMessage({
                  id: 'admin.settings.channelPages.github.lastReceived',
                  defaultMessage: 'Last received',
                })}
                control={
                  <SyncTime
                    at={status?.lastInboundAt}
                    emptyLabel={intl.formatMessage({
                      id: 'admin.settings.channelPages.github.noneReceived',
                      defaultMessage: 'None received',
                    })}
                  />
                }
              />
            </SettingRows>
          </SettingsCard>
        </>
      )}
    </SettingsPage>
  )
}

/**
 * What one repository's issues open in the inbox: nothing, conversations, or
 * tickets (with their team and type). Notes why issues may still not arrive:
 * the repository is switched off or send-only, or its webhook does not
 * deliver comments yet.
 */
function RepositoryInboxRow({
  repository,
  inboxEnabled,
}: {
  repository: GitHubChannelRepository
  inboxEnabled: boolean
}) {
  const intl = useIntl()
  const setRepositoryInbox = useSetGitHubRepositoryInbox()
  const pending = setRepositoryInbox.isPending ? setRepositoryInbox.variables : undefined
  const inboundMode = pending?.inboundMode ?? repository.inboundMode
  const ticketScope = pending?.ticketScope ?? repository.ticketScope
  const optedIn = inboundMode !== 'off'
  const note = !repository.enabled
    ? intl.formatMessage({
        id: 'admin.githubChannel.repositoryPaused',
        defaultMessage: 'Sync is off for this repository.',
      })
    : !repository.receives
      ? intl.formatMessage({
          id: 'admin.githubChannel.repositorySendOnly',
          defaultMessage: 'This repository only sends, so nothing comes in from it.',
        })
      : optedIn && inboxEnabled && !repository.webhookEvents.includes('issue_comment')
        ? intl.formatMessage({
            id: 'admin.githubChannel.repositoryNoComments',
            defaultMessage:
              'Its webhook does not deliver comments yet. Repair it in the GitHub integration.',
          })
        : null
  return (
    <SettingRow
      label={repository.repo}
      description={
        note ??
        (repository.lastInboundAt ? (
          <FormattedMessage
            id="admin.githubChannel.repositoryLastReceived"
            defaultMessage="Last received {time}"
            values={{ time: <TimeAgo date={repository.lastInboundAt} /> }}
          />
        ) : (
          intl.formatMessage({
            id: 'admin.githubChannel.repositoryNothingReceived',
            defaultMessage: 'Nothing received yet',
          })
        ))
      }
      control={
        <GitHubInboundModeControl
          repository={repository.repo}
          inboundMode={inboundMode}
          ticketScope={ticketScope}
          onChange={(setting) =>
            setRepositoryInbox.mutate({ destinationId: repository.id, ...setting })
          }
        />
      }
    />
  )
}

function SyncTime({ at, emptyLabel }: { at: string | null | undefined; emptyLabel: string }) {
  return (
    <span className="text-sm text-muted-foreground">{at ? <TimeAgo date={at} /> : emptyLabel}</span>
  )
}
