'use client'

import {
  IntegrationSection,
  IntegrationFooter,
} from '@/components/admin/settings/integrations/integration-section'
import { automaticCreationLabel } from '@/components/admin/settings/integrations/provider-words'
import { useState, useEffect, useCallback } from 'react'
import { ArrowPathIcon, FolderIcon } from '@heroicons/react/24/solid'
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
import { useUpdateIntegration } from '@/lib/client/mutations'
import { fetchLinearTeamsFn, type LinearTeam } from '@/integrations/linear/server/functions'
import { fetchExternalStatusesFn } from '@/lib/server/functions/external-statuses'
import {
  StatusSyncConfig,
  type ExternalStatus,
} from '@/components/admin/settings/integrations/status-sync-config'
import { LabelToPost } from '@/components/admin/settings/integrations/label-to-post'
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

interface LinearConfigProps {
  integrationId: string
  initialConfig: Record<string, unknown>
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventDescription: {
    id: 'admin.integrationProviders.linear.eventDescription',
    defaultMessage: 'Automatically create a Linear issue when new feedback is submitted',
  },
  destination: {
    id: 'admin.integrationProviders.linear.destination',
    defaultMessage: 'New feedback issues will be created in this team.',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    description: WORDS.eventDescription,
  },
]

export function LinearConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: LinearConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()
  const [teams, setTeams] = useState<LinearTeam[]>([])
  const [loadingTeams, setLoadingTeams] = useState(false)
  const [teamError, setTeamError] = useState<string | null>(null)
  const [selectedTeam, setSelectedTeam] = useState((initialConfig.channelId as string) || '')
  const [externalStatuses, setExternalStatuses] = useState<ExternalStatus[]>([])
  const [integrationEnabled, setIntegrationEnabled] = useState(enabled)
  const [eventSettings, setEventSettings] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      EVENT_CONFIG.map((event) => [
        event.id,
        initialEventMappings.find((m) => m.eventType === event.id)?.enabled ?? false,
      ])
    )
  )

  const fetchTeams = useCallback(async () => {
    setLoadingTeams(true)
    setTeamError(null)
    try {
      const result = await fetchLinearTeamsFn()
      setTeams(result)
    } catch {
      setTeamError(intl.formatMessage(PROVIDER_WORDS.teamsFailed))
    } finally {
      setLoadingTeams(false)
    }
  }, [intl])

  const fetchStatuses = useCallback(async () => {
    try {
      const statuses = await fetchExternalStatusesFn({ data: { integrationType: 'linear' } })
      setExternalStatuses(statuses)
    } catch {
      // Non-critical — status mapping just won't show options
    }
  }, [])

  useEffect(() => {
    fetchTeams()
    fetchStatuses()
  }, [fetchTeams, fetchStatuses])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleTeamChange = (teamId: string) => {
    setSelectedTeam(teamId)
    updateMutation.mutate({ id: integrationId, config: { channelId: teamId } })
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

  return (
    <div className="space-y-4">
      <IntegrationSection
        area="destination"
        summary={
          teams.find((t) => t.id === selectedTeam)?.name ||
          intl.formatMessage(PROVIDER_WORDS.selectTeam)
        }
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="team-select">{intl.formatMessage(PROVIDER_WORDS.team)}</Label>
            <Button
              variant="ghost"
              size="sm"
              onClick={fetchTeams}
              disabled={loadingTeams}
              className="h-8 gap-1.5 text-xs"
            >
              <ArrowPathIcon className={`h-3.5 w-3.5 ${loadingTeams ? 'animate-spin' : ''}`} />
              {intl.formatMessage(PROVIDER_WORDS.refresh)}
            </Button>
          </div>
          {teamError ? (
            <p className="text-sm text-destructive">{teamError}</p>
          ) : (
            <Select
              value={selectedTeam}
              onValueChange={handleTeamChange}
              disabled={loadingTeams || saving || !integrationEnabled}
            >
              <SelectTrigger id="team-select" className="w-full">
                {loadingTeams ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(PROVIDER_WORDS.loadingTeams)}</span>
                  </div>
                ) : (
                  <SelectValue placeholder={intl.formatMessage(PROVIDER_WORDS.selectTeam)} />
                )}
              </SelectTrigger>
              <SelectContent>
                {teams.map((team) => (
                  <SelectItem key={team.id} value={team.id}>
                    <div className="flex items-center gap-2">
                      <FolderIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>
                        {team.key} - {team.name}
                      </span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.destination)}</p>
        </div>
      </IntegrationSection>
      <IntegrationSection
        area="feedback"
        summary={[
          automaticCreationLabel(intl, 'linear'),
          (initialConfig.labelToPost as { enabled?: boolean } | undefined)?.enabled &&
            intl.formatMessage({
              id: 'admin.settings.integrations.label.summary',
              defaultMessage: 'Posts from label',
            }),
        ]
          .filter(Boolean)
          .join(' · ')}
      >
        <div className="space-y-3">
          <Label className="text-base font-medium">
            {intl.formatMessage(PROVIDER_WORDS.events)}
          </Label>
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage(PROVIDER_WORDS.chooseIssueEvents)}
          </p>
          <div className="space-y-3 pt-2">
            {EVENT_CONFIG.map((event) => (
              <div
                key={event.id}
                className="flex items-center justify-between rounded-lg border border-border/50 p-3"
              >
                <div>
                  <div className="font-medium text-sm">
                    {automaticCreationLabel(intl, 'linear')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {intl.formatMessage(event.description)}
                  </div>
                </div>
                <Switch
                  aria-label={automaticCreationLabel(intl, 'linear')}
                  checked={eventSettings[event.id] ?? false}
                  onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
                  disabled={saving || !integrationEnabled}
                />
              </div>
            ))}
          </div>
        </div>

        <LabelToPost
          provider="linear"
          integrationId={integrationId}
          config={initialConfig}
          enabled={integrationEnabled}
        />
        <StatusSyncConfig
          integrationId={integrationId}
          integrationType="linear"
          config={initialConfig}
          enabled={integrationEnabled}
          externalStatuses={externalStatuses}
        />

        <OnDeleteConfig
          integrationId={integrationId}
          integrationType="linear"
          config={initialConfig}
          enabled={integrationEnabled}
        />
      </IntegrationSection>
      <TicketStatusSyncConfig
        integrationType="linear"
        integrationId={integrationId}
        config={initialConfig}
        enabled={integrationEnabled}
        externalStatuses={externalStatuses}
      />
      {saving && (
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <ArrowPathIcon className="h-4 w-4 animate-spin" />
          <span>{intl.formatMessage(PROVIDER_WORDS.saving)}</span>
        </div>
      )}

      {updateMutation.isError && (
        <div className="text-sm text-destructive">
          {errorText(updateMutation.error, intl.formatMessage(PROVIDER_WORDS.saveFailed))}
        </div>
      )}
      <IntegrationFooter>
        <div className="flex items-center justify-between">
          <div>
            <Label htmlFor="enabled-toggle" className="text-base font-medium">
              {intl.formatMessage(PROVIDER_WORDS.integrationEnabled)}
            </Label>
            <p className="text-xs text-muted-foreground">
              {intl.formatMessage(PROVIDER_WORDS.pauseIssueSyncing, { name: 'Linear' })}
            </p>
          </div>
          <Switch
            id="enabled-toggle"
            checked={integrationEnabled}
            onCheckedChange={handleEnabledChange}
            disabled={saving}
          />
        </div>
      </IntegrationFooter>
    </div>
  )
}
