'use client'

import { useState, useEffect, useCallback } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery } from '@tanstack/react-query'
import {
  ArrowPathIcon,
  FolderIcon,
  ChevronRightIcon,
  ChatBubbleLeftRightIcon,
} from '@heroicons/react/24/solid'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { MENU_LABEL } from '@/components/ui/menu'
import { useUpdateIntegration } from '@/lib/client/mutations'
import { useCanOpenSettingsPage } from '@/lib/client/hooks/use-permission'
import {
  fetchGitHubReposFn,
  getGitHubChannelStatusFn,
  type GitHubRepo,
} from '@/integrations/github/server/functions'
import { GitHubRepositoryCard } from '@/integrations/github/ui/github-repository-card'
import { useSetGitHubRepository } from '@/integrations/github/ui/use-github-repository'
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
  repositoriesFailed: {
    id: 'admin.integrationProviders.github.repositoriesFailed',
    defaultMessage: 'Failed to load repositories. Please try again.',
  },
  setUp: { id: 'admin.integrationProviders.github.setUp', defaultMessage: 'Set up' },
  attention: { id: 'admin.integrationProviders.github.attention', defaultMessage: 'Attention' },
  on: { id: 'admin.integrationProviders.github.on', defaultMessage: 'On' },
  off: { id: 'admin.integrationProviders.github.off', defaultMessage: 'Off' },
  connection: { id: 'admin.integrationProviders.github.connection', defaultMessage: 'Connection' },
  repository: { id: 'admin.integrationProviders.github.repository', defaultMessage: 'Repository' },
  loadingRepositories: {
    id: 'admin.integrationProviders.github.loadingRepositories',
    defaultMessage: 'Loading repositories…',
  },
  selectRepository: {
    id: 'admin.integrationProviders.github.selectRepository',
    defaultMessage: 'Select a repository',
  },
  destination: {
    id: 'admin.integrationProviders.github.destination',
    defaultMessage: 'New feedback issues will be created in this repository.',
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
  // GitHub's two issue states, by the names its API reports.
  const githubStatuses = [
    { id: 'Open', name: intl.formatMessage(WORDS.open) },
    { id: 'Closed', name: intl.formatMessage(WORDS.closed) },
  ]
  const updateMutation = useUpdateIntegration()
  const repositoryMutation = useSetGitHubRepository()
  // The inbox channel's page has its own gate; the link shows only to whom it opens.
  const canOpenInboxChannel = useCanOpenSettingsPage('/admin/settings/channels/github')
  const [repos, setRepos] = useState<GitHubRepo[]>([])
  const [loadingRepos, setLoadingRepos] = useState(false)
  const [repoError, setRepoError] = useState<string | null>(null)
  const [selectedRepo, setSelectedRepo] = useState((initialConfig.channelId as string) || '')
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

  const fetchRepos = useCallback(async () => {
    setLoadingRepos(true)
    setRepoError(null)
    try {
      const result = await fetchGitHubReposFn()
      setRepos(result)
    } catch {
      setRepoError(intl.formatMessage(WORDS.repositoriesFailed))
    } finally {
      setLoadingRepos(false)
    }
  }, [intl])

  useEffect(() => {
    fetchRepos()
  }, [fetchRepos])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  // The server moves the repository's webhook with the selection, so the
  // choice goes through its own endpoint rather than a plain config write.
  const handleRepoChange = (ownerRepo: string) => {
    const previous = selectedRepo
    setSelectedRepo(ownerRepo)
    repositoryMutation.mutate(ownerRepo, { onError: () => setSelectedRepo(previous) })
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

  const saving = updateMutation.isPending || repositoryMutation.isPending
  const saveError = updateMutation.error ?? repositoryMutation.error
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
            <div className="flex items-center justify-between">
              <Label htmlFor="repo-select">{intl.formatMessage(WORDS.repository)}</Label>
              <Button
                variant="ghost"
                size="sm"
                onClick={fetchRepos}
                disabled={loadingRepos}
                className="h-8 gap-1.5 text-xs"
              >
                <ArrowPathIcon className={`h-3.5 w-3.5 ${loadingRepos ? 'animate-spin' : ''}`} />
                {intl.formatMessage(PROVIDER_WORDS.refresh)}
              </Button>
            </div>
            {repoError ? (
              <p className="text-sm text-destructive">{repoError}</p>
            ) : (
              <Select
                value={selectedRepo}
                onValueChange={handleRepoChange}
                disabled={loadingRepos || saving || !integrationEnabled}
              >
                <SelectTrigger id="repo-select" className="w-full">
                  {loadingRepos ? (
                    <div className="flex items-center gap-2">
                      <ArrowPathIcon className="h-4 w-4 animate-spin" />
                      <span>{intl.formatMessage(WORDS.loadingRepositories)}</span>
                    </div>
                  ) : (
                    <SelectValue placeholder={intl.formatMessage(WORDS.selectRepository)} />
                  )}
                </SelectTrigger>
                <SelectContent>
                  {repos.map((repo) => (
                    <SelectItem key={repo.id} value={repo.fullName}>
                      <div className="flex items-center gap-2">
                        <FolderIcon className="h-3.5 w-3.5 text-muted-foreground" />
                        <span>{repo.fullName}</span>
                      </div>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.destination)}</p>
            {selectedRepo && <GitHubRepositoryCard repository={selectedRepo} />}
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
    </div>
  )
}
