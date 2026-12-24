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
import { fetchExternalStatusesFn } from '@/lib/server/functions/external-statuses'
import {
  StatusSyncConfig,
  type ExternalStatus,
} from '@/components/admin/settings/integrations/status-sync-config'
import { TicketStatusSyncConfig } from '@/components/admin/settings/integrations/ticket-status-sync-config'
import { OnDeleteConfig } from '@/components/admin/settings/integrations/on-delete-config'
import {
  fetchClickUpSpacesFn,
  fetchClickUpListsFn,
  type ClickUpSpace,
  type ClickUpList,
} from '@/integrations/clickup/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface ClickUpConfigProps {
  integrationId: string
  initialConfig: Record<string, unknown>
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventDescription: {
    id: 'admin.integrationProviders.clickup.eventDescription',
    defaultMessage: 'Automatically create a ClickUp task when new feedback is submitted',
  },
  spacesFailed: {
    id: 'admin.integrationProviders.clickup.spacesFailed',
    defaultMessage: 'Failed to load spaces. Please try again.',
  },
  listsFailed: {
    id: 'admin.integrationProviders.clickup.listsFailed',
    defaultMessage: 'Failed to load lists. Please try again.',
  },
  space: { id: 'admin.integrationProviders.clickup.space', defaultMessage: 'Space' },
  loadingSpaces: {
    id: 'admin.integrationProviders.clickup.loadingSpaces',
    defaultMessage: 'Loading spaces…',
  },
  selectSpace: {
    id: 'admin.integrationProviders.clickup.selectSpace',
    defaultMessage: 'Select a space',
  },
  spaceHint: {
    id: 'admin.integrationProviders.clickup.spaceHint',
    defaultMessage: 'Select the space that contains the list for new feedback tasks.',
  },
  list: { id: 'admin.integrationProviders.clickup.list', defaultMessage: 'List' },
  loadingLists: {
    id: 'admin.integrationProviders.clickup.loadingLists',
    defaultMessage: 'Loading lists…',
  },
  selectList: {
    id: 'admin.integrationProviders.clickup.selectList',
    defaultMessage: 'Select a list',
  },
  selectSpaceFirst: {
    id: 'admin.integrationProviders.clickup.selectSpaceFirst',
    defaultMessage: 'Select a space first',
  },
  destination: {
    id: 'admin.integrationProviders.clickup.destination',
    defaultMessage: 'New feedback tasks will be created in this list.',
  },
  finishSetup: {
    id: 'admin.integrationProviders.clickup.finishSetup',
    defaultMessage: 'Turn status sync off and on to finish setup.',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    description: WORDS.eventDescription,
  },
]

export function ClickUpConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: ClickUpConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()

  const [spaces, setSpaces] = useState<ClickUpSpace[]>([])
  const [loadingSpaces, setLoadingSpaces] = useState(false)
  const [spaceError, setSpaceError] = useState<string | null>(null)
  // Older installs saved the chosen space over teamId, which holds the workspace.
  const [selectedSpace, setSelectedSpace] = useState(
    (initialConfig.spaceId as string) ||
      (initialConfig.channelId ? (initialConfig.teamId as string) : '')
  )

  const [lists, setLists] = useState<ClickUpList[]>([])
  const [loadingLists, setLoadingLists] = useState(false)
  const [listError, setListError] = useState<string | null>(null)
  const [selectedList, setSelectedList] = useState((initialConfig.channelId as string) || '')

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

  const fetchSpaces = useCallback(async () => {
    setLoadingSpaces(true)
    setSpaceError(null)
    try {
      const result = await fetchClickUpSpacesFn()
      setSpaces(result)
    } catch {
      setSpaceError(intl.formatMessage(WORDS.spacesFailed))
    } finally {
      setLoadingSpaces(false)
    }
  }, [intl])

  const fetchLists = useCallback(
    async (spaceId: string) => {
      setLoadingLists(true)
      setListError(null)
      try {
        const result = await fetchClickUpListsFn({ data: { spaceId } })
        setLists(result)
      } catch {
        setListError(intl.formatMessage(WORDS.listsFailed))
      } finally {
        setLoadingLists(false)
      }
    },
    [intl]
  )

  useEffect(() => {
    fetchSpaces()
    fetchExternalStatusesFn({ data: { integrationType: 'clickup' } })
      .then(setExternalStatuses)
      .catch(() => {})
  }, [fetchSpaces])

  useEffect(() => {
    if (selectedSpace) {
      fetchLists(selectedSpace)
    }
  }, [selectedSpace, fetchLists])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleSpaceChange = (spaceId: string) => {
    setSelectedSpace(spaceId)
    setSelectedList('')
    setLists([])
    updateMutation.mutate({ id: integrationId, config: { spaceId, channelId: '' } })
  }

  const handleListChange = (listId: string) => {
    setSelectedList(listId)
    updateMutation.mutate({
      id: integrationId,
      config: { spaceId: selectedSpace, channelId: listId },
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
          lists.find((l) => l.id === selectedList)?.name || intl.formatMessage(WORDS.selectSpace)
        }
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="space-select">{intl.formatMessage(WORDS.space)}</Label>
            <Button
              variant="ghost"
              size="sm"
              onClick={fetchSpaces}
              disabled={loadingSpaces}
              className="h-8 gap-1.5 text-xs"
            >
              <ArrowPathIcon className={`h-3.5 w-3.5 ${loadingSpaces ? 'animate-spin' : ''}`} />
              {intl.formatMessage(PROVIDER_WORDS.refresh)}
            </Button>
          </div>
          {spaceError ? (
            <p className="text-sm text-destructive">{spaceError}</p>
          ) : (
            <Select
              value={selectedSpace}
              onValueChange={handleSpaceChange}
              disabled={loadingSpaces || saving || !integrationEnabled}
            >
              <SelectTrigger id="space-select" className="w-full">
                {loadingSpaces ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(WORDS.loadingSpaces)}</span>
                  </div>
                ) : (
                  <SelectValue placeholder={intl.formatMessage(WORDS.selectSpace)} />
                )}
              </SelectTrigger>
              <SelectContent>
                {spaces.map((space) => (
                  <SelectItem key={space.id} value={space.id}>
                    <div className="flex items-center gap-2">
                      <FolderIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{space.name}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.spaceHint)}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="list-select">{intl.formatMessage(WORDS.list)}</Label>
          {listError ? (
            <p className="text-sm text-destructive">{listError}</p>
          ) : (
            <Select
              value={selectedList}
              onValueChange={handleListChange}
              disabled={!selectedSpace || loadingLists || saving || !integrationEnabled}
            >
              <SelectTrigger id="list-select" className="w-full">
                {loadingLists ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(WORDS.loadingLists)}</span>
                  </div>
                ) : (
                  <SelectValue
                    placeholder={
                      selectedSpace
                        ? intl.formatMessage(WORDS.selectList)
                        : intl.formatMessage(WORDS.selectSpaceFirst)
                    }
                  />
                )}
              </SelectTrigger>
              <SelectContent>
                {lists.map((list) => (
                  <SelectItem key={list.id} value={list.id}>
                    {list.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.destination)}</p>
        </div>
      </IntegrationSection>
      <IntegrationSection area="feedback" summary={automaticCreationLabel(intl, 'clickup')}>
        <div className="space-y-3">
          <Label className="text-base font-medium">
            {intl.formatMessage(PROVIDER_WORDS.events)}
          </Label>
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage(PROVIDER_WORDS.chooseTaskEvents)}
          </p>
          <div className="space-y-3 pt-2">
            {EVENT_CONFIG.map((event) => (
              <div
                key={event.id}
                className="flex items-center justify-between rounded-lg border border-border/50 p-3"
              >
                <div>
                  <div className="font-medium text-sm">
                    {automaticCreationLabel(intl, 'clickup')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {intl.formatMessage(event.description)}
                  </div>
                </div>
                <Switch
                  aria-label={automaticCreationLabel(intl, 'clickup')}
                  checked={eventSettings[event.id] ?? false}
                  onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
                  disabled={saving || !integrationEnabled}
                />
              </div>
            ))}
          </div>
        </div>

        {initialConfig.statusSyncEnabled === true &&
          initialConfig.webhookSecretFromProvider !== true && (
            <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.finishSetup)}</p>
          )}

        <StatusSyncConfig
          integrationId={integrationId}
          integrationType="clickup"
          config={initialConfig}
          enabled={integrationEnabled}
          externalStatuses={externalStatuses}
        />

        <OnDeleteConfig
          integrationId={integrationId}
          integrationType="clickup"
          config={initialConfig}
          enabled={integrationEnabled}
        />
      </IntegrationSection>
      <TicketStatusSyncConfig
        integrationType="clickup"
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
              {intl.formatMessage(PROVIDER_WORDS.pauseTaskSyncing, { name: 'ClickUp' })}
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
