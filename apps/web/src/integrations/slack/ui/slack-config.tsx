import { SlackAgentCard } from './slack-agent-card'
import { missingSlackScopes } from '../scopes'
import { useMemo, useState } from 'react'
import { ArrowPathIcon, HashtagIcon, LockClosedIcon } from '@heroicons/react/24/solid'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useUpdateIntegration } from '@/lib/client/mutations'
import { adminQueries } from '@/lib/client/queries/admin'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { fetchSlackChannelsFn, type SlackChannel } from '@/integrations/slack/server/functions'
import {
  NotificationChannelRouter,
  type NotificationChannel,
} from '@/components/admin/settings/integrations/shared/notification-channel-router'
import { useIntl, type MessageDescriptor } from 'react-intl'
import {
  PROVIDER_WORDS,
  routedEvents,
} from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'
import { useStatusEventConfigs } from '@/components/admin/settings/integrations/shared/status-events'

// ============================================
// Types
// ============================================

interface SlackConfigProps {
  integrationId: string
  initialConfig: { channelId?: string; scopes?: string }
  initialEventMappings: { id: string; eventType: string; enabled: boolean }[]
  notificationChannels?: NotificationChannel[]
  enabled: boolean
}

// ============================================
// Constants
// ============================================

// ============================================
// Helpers
// ============================================

const SLACK_EVENTS = ['post', 'status', 'comment', 'changelog', 'conversation', 'message'] as const

const WORDS = {
  pause: {
    id: 'admin.integrationProviders.slack.pause',
    defaultMessage: 'Turn off to pause all Slack features',
  },
  reconnectTitle: {
    id: 'admin.integrationProviders.slack.reconnectTitle',
    defaultMessage: 'Reconnect to enable @Quackback',
  },
  reconnectDescription: {
    id: 'admin.integrationProviders.slack.reconnectDescription',
    defaultMessage:
      'Grant the new Slack permissions to use the assistant. Your notifications keep working.',
  },
  reconnect: {
    id: 'admin.integrationProviders.slack.reconnect',
    defaultMessage: 'Reconnect Slack',
  },
} satisfies Record<string, MessageDescriptor>

function useSlackChannels() {
  const intl = useIntl()
  const queryClient = useQueryClient()
  const query = useQuery({
    queryKey: ['slack-channels'],
    queryFn: () => fetchSlackChannelsFn({ data: { force: false } }),
    staleTime: 5 * 60 * 1000, // 5 minutes — matches the server-side cache TTL
    retry: 1,
  })

  const refresh = () => {
    queryClient.fetchQuery({
      queryKey: ['slack-channels'],
      queryFn: () => fetchSlackChannelsFn({ data: { force: true } }),
    })
  }

  return {
    channels: query.data ?? [],
    loading: query.isLoading || query.isFetching,
    error: query.isError ? intl.formatMessage(PROVIDER_WORDS.channelsFailed) : null,
    refresh,
  }
}

// ============================================
// Main Component
// ============================================

export function SlackConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  notificationChannels: initialChannels,
  enabled,
}: SlackConfigProps) {
  const intl = useIntl()
  const statusEvents = useStatusEventConfigs()
  const events = useMemo(
    () => [...routedEvents(intl, [...SLACK_EVENTS]), ...statusEvents],
    [intl, statusEvents]
  )
  const updateMutation = useUpdateIntegration()
  const {
    channels,
    loading: loadingChannels,
    error: channelError,
    refresh: refreshChannels,
  } = useSlackChannels()
  const boardsQuery = useQuery(adminQueries.boards())
  const boards = (boardsQuery.data ?? []).map((b) => ({ id: b.id, name: b.name }))
  const [integrationEnabled, setIntegrationEnabled] = useState(enabled)

  // Use notificationChannels if available, otherwise fall back to legacy single-channel
  const notificationChannels: NotificationChannel[] = initialChannels?.length
    ? initialChannels
    : initialConfig.channelId
      ? [
          {
            channelId: initialConfig.channelId,
            events: events.map((e) => ({
              eventType: e.id,
              enabled: initialEventMappings.find((m) => m.eventType === e.id)?.enabled ?? false,
            })),
            boardIds: null,
          },
        ]
      : []

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const saving = updateMutation.isPending

  return (
    <div className="space-y-6">
      {missingSlackScopes(initialConfig.scopes).length > 0 && (
        <div className="rounded-lg border p-4 text-sm">
          <p className="font-medium">{intl.formatMessage(WORDS.reconnectTitle)}</p>
          <p className="text-muted-foreground">{intl.formatMessage(WORDS.reconnectDescription)}</p>
          <a className="underline" href="/oauth/slack/connect">
            {intl.formatMessage(WORDS.reconnect)}
          </a>
        </div>
      )}
      <SlackAgentCard />
      {/* Enable/Disable Toggle */}
      <div className="flex items-center justify-between">
        <div>
          <Label htmlFor="enabled-toggle" className="text-base font-medium">
            {intl.formatMessage(PROVIDER_WORDS.integrationEnabled)}
          </Label>
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.pause)}</p>
        </div>
        <Switch
          id="enabled-toggle"
          checked={integrationEnabled}
          onCheckedChange={handleEnabledChange}
          disabled={saving}
        />
      </div>

      <div className="border-t border-border/30" />

      {/* Notification Routing */}
      <div className="space-y-3">
        <div>
          <Label className="text-base font-medium">
            {intl.formatMessage(PROVIDER_WORDS.notificationRouting)}
          </Label>
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage(PROVIDER_WORDS.routeEvents, { name: 'Slack' })}
          </p>
        </div>

        <NotificationChannelRouter<SlackChannel>
          integrationId={integrationId}
          enabled={integrationEnabled}
          events={events}
          channels={channels}
          notificationChannels={notificationChannels}
          boards={boards}
          loadingChannels={loadingChannels}
          channelError={channelError}
          onRefreshChannels={refreshChannels}
          renderChannelIcon={(channel) => {
            const Icon = channel?.isPrivate ? LockClosedIcon : HashtagIcon
            return <Icon className="h-3.5 w-3.5 text-muted-foreground" />
          }}
        />
      </div>

      {/* Saving indicator (for enable/disable toggle) */}
      {saving && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <ArrowPathIcon className="h-4 w-4 animate-spin" />
          <span>{intl.formatMessage(PROVIDER_WORDS.saving)}</span>
        </div>
      )}

      {/* Error message */}
      {updateMutation.isError && (
        <div className="text-sm text-destructive">
          {errorText(updateMutation.error, intl.formatMessage(PROVIDER_WORDS.saveFailed))}
        </div>
      )}
    </div>
  )
}
