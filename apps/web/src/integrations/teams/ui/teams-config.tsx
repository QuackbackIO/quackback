import { useState, useEffect, useCallback } from 'react'
import { ArrowPathIcon, HashtagIcon } from '@heroicons/react/24/solid'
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
import {
  IntegrationSection,
  IntegrationFooter,
} from '@/components/admin/settings/integrations/integration-section'
import { useUpdateIntegration } from '@/lib/client/mutations'
import { EventSections } from '@/components/admin/settings/integrations/shared/event-sections'
import { useStatusEventConfigs } from '@/components/admin/settings/integrations/shared/status-events'
import {
  fetchTeamsTeamsFn,
  fetchTeamsChannelsFn,
  type TeamsTeam,
  type TeamsChannel,
} from '@/integrations/teams/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import {
  FEEDBACK_EVENTS,
  PROVIDER_WORDS,
} from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface TeamsConfigProps {
  integrationId: string
  initialConfig: { channelId?: string; teamId?: string }
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  teamHint: {
    id: 'admin.integrationProviders.teams.teamHint',
    defaultMessage: 'Select the Microsoft Teams team where notifications should be posted.',
  },
  channelHint: {
    id: 'admin.integrationProviders.teams.channelHint',
    defaultMessage:
      'The bot will post notifications to this channel. Make sure the bot has been added to your team.',
  },
} satisfies Record<string, MessageDescriptor>

export function TeamsConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: TeamsConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()
  const statusEvents = useStatusEventConfigs()
  const events = [
    ...FEEDBACK_EVENTS.map((event) => ({
      id: event.id,
      label: intl.formatMessage(event.label),
      description: intl.formatMessage(event.description),
    })),
    ...statusEvents,
  ]
  const [teams, setTeams] = useState<TeamsTeam[]>([])
  const [channels, setChannels] = useState<TeamsChannel[]>([])
  const [loadingTeams, setLoadingTeams] = useState(false)
  const [loadingChannels, setLoadingChannels] = useState(false)
  const [teamError, setTeamError] = useState<string | null>(null)
  const [channelError, setChannelError] = useState<string | null>(null)
  const [selectedTeam, setSelectedTeam] = useState(initialConfig.teamId || '')
  const [selectedChannel, setSelectedChannel] = useState(initialConfig.channelId || '')
  const [integrationEnabled, setIntegrationEnabled] = useState(enabled)
  const [eventSettings, setEventSettings] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      events.map((event) => [
        event.id,
        initialEventMappings.find((m) => m.eventType === event.id)?.enabled ?? false,
      ])
    )
  )

  const fetchTeams = useCallback(async () => {
    setLoadingTeams(true)
    setTeamError(null)
    try {
      const result = await fetchTeamsTeamsFn()
      setTeams(result)
    } catch {
      setTeamError(intl.formatMessage(PROVIDER_WORDS.teamsFailed))
    } finally {
      setLoadingTeams(false)
    }
  }, [intl])

  const fetchChannels = useCallback(
    async (teamId: string) => {
      setLoadingChannels(true)
      setChannelError(null)
      try {
        const result = await fetchTeamsChannelsFn({ data: { teamId } })
        setChannels(result)
      } catch {
        setChannelError(intl.formatMessage(PROVIDER_WORDS.channelsFailed))
      } finally {
        setLoadingChannels(false)
      }
    },
    [intl]
  )

  useEffect(() => {
    fetchTeams()
  }, [fetchTeams])

  useEffect(() => {
    if (selectedTeam) {
      fetchChannels(selectedTeam)
    }
  }, [selectedTeam, fetchChannels])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleTeamChange = (teamId: string) => {
    setSelectedTeam(teamId)
    setSelectedChannel('')
    setChannels([])
    updateMutation.mutate({
      id: integrationId,
      config: { teamId, channelId: '' },
    })
  }

  const handleChannelChange = (channelId: string) => {
    setSelectedChannel(channelId)
    updateMutation.mutate({
      id: integrationId,
      config: { teamId: selectedTeam, channelId },
    })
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
          channels.find((c) => c.id === selectedChannel)?.name ||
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
                    <span>{team.name}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.teamHint)}</p>
        </div>

        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="channel-select">{intl.formatMessage(PROVIDER_WORDS.channel)}</Label>
            {selectedTeam && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => fetchChannels(selectedTeam)}
                disabled={loadingChannels}
                className="h-8 gap-1.5 text-xs"
              >
                <ArrowPathIcon className={`h-3.5 w-3.5 ${loadingChannels ? 'animate-spin' : ''}`} />
                {intl.formatMessage(PROVIDER_WORDS.refresh)}
              </Button>
            )}
          </div>
          {channelError ? (
            <p className="text-sm text-destructive">{channelError}</p>
          ) : (
            <Select
              value={selectedChannel}
              onValueChange={handleChannelChange}
              disabled={!selectedTeam || loadingChannels || saving || !integrationEnabled}
            >
              <SelectTrigger id="channel-select" className="w-full">
                {loadingChannels ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(PROVIDER_WORDS.loadingChannels)}</span>
                  </div>
                ) : (
                  <SelectValue
                    placeholder={intl.formatMessage(
                      selectedTeam ? PROVIDER_WORDS.selectChannel : PROVIDER_WORDS.selectTeamFirst
                    )}
                  />
                )}
              </SelectTrigger>
              <SelectContent>
                {channels.map((channel) => (
                  <SelectItem key={channel.id} value={channel.id}>
                    <div className="flex items-center gap-2">
                      <HashtagIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{channel.name}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.channelHint)}</p>
        </div>
      </IntegrationSection>
      <EventSections
        events={events}
        active={(event) => !!eventSettings[event.id]}
        renderControl={(event) => (
          <Switch
            aria-label={event.label}
            checked={eventSettings[event.id] ?? false}
            onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
            disabled={saving || !integrationEnabled}
          />
        )}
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
              {intl.formatMessage(PROVIDER_WORDS.notificationsEnabled)}
            </Label>
            <p className="text-xs text-muted-foreground">
              {intl.formatMessage(PROVIDER_WORDS.pauseNotifications, { name: 'Teams' })}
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
