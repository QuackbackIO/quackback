'use client'

import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowPathIcon, ChevronRightIcon, ChatBubbleLeftRightIcon } from '@heroicons/react/24/solid'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Badge } from '@/components/ui/badge'
import { MENU_LABEL } from '@/components/ui/menu'
import { useUpdateIntegration } from '@/lib/client/mutations'
import { useCanOpenSettingsPage } from '@/lib/client/hooks/use-permission'
import { getGitHubChannelStatusFn } from '@/integrations/github/server/functions'
import { GitHubRepositoryList } from '@/integrations/github/ui/github-repository-list'
import { GitHubPeople } from '@/integrations/github/ui/github-people'
import { StatusSyncConfig } from '@/components/admin/settings/integrations/status-sync-config'
import { TicketStatusSyncConfig } from '@/components/admin/settings/integrations/ticket-status-sync-config'
import { OnDeleteConfig } from '@/components/admin/settings/integrations/on-delete-config'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface GitHubConfigProps {
  integrationId: string
  initialConfig: Record<string, unknown>
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventDescription: {
    id: 'admin.integrationProviders.github.eventDescription',
    defaultMessage: 'Automatically create a GitHub issue when new feedback is submitted.',
  },
  setUp: { id: 'admin.integrationProviders.github.setUp', defaultMessage: 'Set up' },
  attention: { id: 'admin.integrationProviders.github.attention', defaultMessage: 'Attention' },
  on: { id: 'admin.integrationProviders.github.on', defaultMessage: 'On' },
  off: { id: 'admin.integrationProviders.github.off', defaultMessage: 'Off' },
  connection: { id: 'admin.integrationProviders.github.connection', defaultMessage: 'Connection' },
  listHelp: {
    id: 'admin.githubRepository.listHelp',
    defaultMessage:
      "Issues from new feedback go to every repository set to send. A ticket's issue goes to the repository you pick, or the default one, and a repository can open one for each new ticket it matches.",
  },
  feedback: { id: 'admin.integrationProviders.github.feedback', defaultMessage: 'Feedback' },
  support: { id: 'admin.integrationProviders.github.support', defaultMessage: 'Support' },
  inbox: { id: 'admin.integrationProviders.github.inbox', defaultMessage: 'Inbox channel' },
  inboxDescription: {
    id: 'admin.integrationProviders.github.inboxDescription',
    defaultMessage: 'Issues and comments as conversations. Managed in Channels.',
  },
  ticketSync: {
    id: 'admin.integrationProviders.github.ticketSync',
    defaultMessage: 'Sync ticket statuses',
  },
  ticketSyncDescription: {
    id: 'admin.integrationProviders.github.ticketSyncDescription',
    defaultMessage: 'Update linked issues when ticket status changes.',
  },
  open: { id: 'admin.integrationProviders.github.open', defaultMessage: 'Open' },
  closed: { id: 'admin.integrationProviders.github.closed', defaultMessage: 'Closed' },
  closedNotPlanned: {
    id: 'admin.integrationProviders.github.closedNotPlanned',
    defaultMessage: 'Closed (not planned)',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    label: PROVIDER_WORDS.createIssueEvent,
    description: WORDS.eventDescription,
  },
]

export function GitHubConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: GitHubConfigProps) {
  const intl = useIntl()
  // The issue states GitHub sync maps, by the names the server uses (see
  // `GITHUB_ISSUE_STATES`).
  const githubStatuses = [
    { id: 'Open', name: intl.formatMessage(WORDS.open) },
    { id: 'Closed', name: intl.formatMessage(WORDS.closed) },
    { id: 'Closed (not planned)', name: intl.formatMessage(WORDS.closedNotPlanned) },
  ]
  const updateMutation = useUpdateIntegration()
  // The inbox channel's page has its own gate; the link shows only to whom it opens.
  const canOpenInboxChannel = useCanOpenSettingsPage('/admin/settings/channels/github')
  const [integrationEnabled, setIntegrationEnabled] = useState(enabled)
  const [eventSettings, setEventSettings] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      EVENT_CONFIG.map((event) => [
        event.id,
        initialEventMappings.find((m) => m.eventType === event.id)?.enabled ?? false,
      ])
    )
  )
  const inboxQuery = useQuery({
    queryKey: ['settings', 'github-channel-status'],
    queryFn: () => getGitHubChannelStatusFn(),
    staleTime: 60_000,
  })

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleEventToggle = (eventId: string, checked: boolean) => {
    const newSettings = { ...eventSettings, [eventId]: checked }
    setEventSettings(newSettings)
    updateMutation.mutate({
      id: integrationId,
      eventMappings: Object.entries(newSettings).map(([eventType, enabled]) => ({
        eventType,
        enabled,
      })),
    })
  }

  const saving = updateMutation.isPending
  const saveError = updateMutation.error
  const inbox = inboxQuery.data
  const inboxAttention = !!inbox?.connected && (!!inbox.lastError || inbox.status !== 'active')
  const inboxBadge = !inbox?.connected
    ? { label: intl.formatMessage(WORDS.setUp), variant: 'secondary' as const }
    : inboxAttention
      ? { label: intl.formatMessage(WORDS.attention), variant: 'destructive' as const }
      : inbox.inboxEnabled
        ? { label: intl.formatMessage(WORDS.on), variant: 'default' as const }
        : { label: intl.formatMessage(WORDS.off), variant: 'secondary' as const }

  return (
    <div className="space-y-6">
      <section className="rounded-xl border border-border/50 bg-card shadow-sm overflow-hidden">
        <div className="border-b border-border/50 px-6 py-4">
          <h2 className="text-base font-semibold">{intl.formatMessage(WORDS.connection)}</h2>
        </div>
        <div className="space-y-6 p-6">
          <div className="flex items-center justify-between">
            <div>
              <Label htmlFor="enabled-toggle" className="text-base font-medium">
                {intl.formatMessage(PROVIDER_WORDS.integrationEnabled)}
              </Label>
              <p className="text-xs text-muted-foreground">
                {intl.formatMessage(PROVIDER_WORDS.pauseIssueSyncing, { name: 'GitHub' })}
              </p>
            </div>
            <Switch
              id="enabled-toggle"
              checked={integrationEnabled}
              onCheckedChange={handleEnabledChange}
              disabled={saving}
            />
          </div>

          <div className="space-y-2">
            <GitHubRepositoryList
              disabled={!integrationEnabled}
              inboxOff={!!inbox && !inbox.inboxEnabled}
            />
            <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.listHelp)}</p>
          </div>

          {saving && (
            <div className="flex items-center gap-2 text-sm text-muted-foreground">
              <ArrowPathIcon className="h-4 w-4 animate-spin" />
              <span>{intl.formatMessage(PROVIDER_WORDS.saving)}</span>
            </div>
          )}

          {saveError && (
            <div className="text-sm text-destructive">
              {errorText(saveError, intl.formatMessage(PROVIDER_WORDS.saveFailed))}
            </div>
          )}
        </div>
      </section>

      <div className="space-y-2">
        <span className={MENU_LABEL}>{intl.formatMessage(WORDS.feedback)}</span>
        <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
          {EVENT_CONFIG.map((event, i) => (
            <div
              key={event.id}
              className={`flex items-center justify-between gap-3 px-4 py-3 ${
                i > 0 ? 'border-t border-border' : ''
              }`}
            >
              <div className="pe-4">
                <p className="text-sm font-medium">{intl.formatMessage(event.label)}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {intl.formatMessage(event.description)}
                </p>
              </div>
              <Switch
                checked={eventSettings[event.id] ?? false}
                onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
                disabled={saving || !integrationEnabled}
              />
            </div>
          ))}
          <div className="border-t border-border px-4 py-4">
            <StatusSyncConfig
              integrationId={integrationId}
              integrationType="github"
              config={initialConfig}
              enabled={integrationEnabled}
              externalStatuses={githubStatuses}
            />
            <OnDeleteConfig
              integrationId={integrationId}
              integrationType="github"
              config={initialConfig}
              enabled={integrationEnabled}
            />
          </div>
        </section>
      </div>

      {canOpenInboxChannel && (
        <div className="space-y-2">
          <span className={MENU_LABEL}>{intl.formatMessage(WORDS.support)}</span>
          <section className="overflow-hidden rounded-xl border border-border/60 bg-card">
            <Link
              to="/admin/settings/channels/github"
              className="flex items-center justify-between gap-3 px-4 py-3 hover:bg-muted/40"
            >
              <div className="flex items-center gap-3 min-w-0">
                <ChatBubbleLeftRightIcon className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0">
                  <p className="text-sm font-medium">{intl.formatMessage(WORDS.inbox)}</p>
                  <p className="text-xs text-muted-foreground">
                    {intl.formatMessage(WORDS.inboxDescription)}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Badge size="sm" variant={inboxBadge.variant}>
                  {inboxBadge.label}
                </Badge>
                <ChevronRightIcon className="rtl:-scale-x-100 size-3.5 text-muted-foreground" />
              </div>
            </Link>
            <div className="border-t border-border px-4 py-4">
              <p className="mb-3 text-sm font-medium">{intl.formatMessage(WORDS.ticketSync)}</p>
              <p className="mb-3 text-xs text-muted-foreground">
                {intl.formatMessage(WORDS.ticketSyncDescription)}
              </p>
              <TicketStatusSyncConfig
                integrationId={integrationId}
                config={initialConfig}
                enabled={integrationEnabled}
                externalStatuses={githubStatuses}
              />
            </div>
          </section>
        </div>
      )}

      <GitHubPeople disabled={!integrationEnabled} />
    </div>
  )
}
