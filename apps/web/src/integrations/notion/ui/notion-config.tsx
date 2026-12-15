import {
  IntegrationSection,
  IntegrationFooter,
} from '@/components/admin/settings/integrations/integration-section'
import { automaticCreationLabel } from '@/components/admin/settings/integrations/provider-words'
import { useState, useEffect, useCallback } from 'react'
import { ArrowPathIcon } from '@heroicons/react/24/solid'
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
import { OnDeleteConfig } from '@/components/admin/settings/integrations/on-delete-config'
import { fetchNotionDatabasesFn, type NotionDatabase } from '@/integrations/notion/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface NotionConfigProps {
  integrationId: string
  initialConfig: { channelId?: string }
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventDescription: {
    id: 'admin.integrationProviders.notion.eventDescription',
    defaultMessage: 'Create a page when a user submits new feedback',
  },
  databasesFailed: {
    id: 'admin.integrationProviders.notion.databasesFailed',
    defaultMessage: 'Failed to load databases. Please try again.',
  },
  pause: {
    id: 'admin.integrationProviders.notion.pause',
    defaultMessage: 'Turn off to pause creating Notion pages from feedback',
  },
  database: { id: 'admin.integrationProviders.notion.database', defaultMessage: 'Target database' },
  loadingDatabases: {
    id: 'admin.integrationProviders.notion.loadingDatabases',
    defaultMessage: 'Loading databases…',
  },
  selectDatabase: {
    id: 'admin.integrationProviders.notion.selectDatabase',
    defaultMessage: 'Select a database',
  },
  destination: {
    id: 'admin.integrationProviders.notion.destination',
    defaultMessage:
      'New feedback will be added as pages in this database. The database must have a Title property.',
  },
  chooseEvents: {
    id: 'admin.integrationProviders.notion.chooseEvents',
    defaultMessage: 'Choose which events create pages',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    description: WORDS.eventDescription,
  },
]

export function NotionConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: NotionConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()
  const [databases, setDatabases] = useState<NotionDatabase[]>([])
  const [loadingDatabases, setLoadingDatabases] = useState(false)
  const [databaseError, setDatabaseError] = useState<string | null>(null)
  const [selectedDatabase, setSelectedDatabase] = useState(initialConfig.channelId || '')
  const [integrationEnabled, setIntegrationEnabled] = useState(enabled)
  const [eventSettings, setEventSettings] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      EVENT_CONFIG.map((event) => [
        event.id,
        initialEventMappings.find((m) => m.eventType === event.id)?.enabled ?? false,
      ])
    )
  )

  const fetchDatabases = useCallback(async () => {
    setLoadingDatabases(true)
    setDatabaseError(null)
    try {
      const result = await fetchNotionDatabasesFn()
      setDatabases(result)
    } catch {
      setDatabaseError(intl.formatMessage(WORDS.databasesFailed))
    } finally {
      setLoadingDatabases(false)
    }
  }, [intl])

  useEffect(() => {
    fetchDatabases()
  }, [fetchDatabases])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleDatabaseChange = (databaseId: string) => {
    setSelectedDatabase(databaseId)
    updateMutation.mutate({ id: integrationId, config: { channelId: databaseId } })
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
          databases.find((d) => d.id === selectedDatabase)?.name ||
          intl.formatMessage(WORDS.selectDatabase)
        }
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="database-select">{intl.formatMessage(WORDS.database)}</Label>
            <Button
              variant="ghost"
              size="sm"
              onClick={fetchDatabases}
              disabled={loadingDatabases}
              className="h-8 gap-1.5 text-xs"
            >
              <ArrowPathIcon className={`h-3.5 w-3.5 ${loadingDatabases ? 'animate-spin' : ''}`} />
              {intl.formatMessage(PROVIDER_WORDS.refresh)}
            </Button>
          </div>
          {databaseError ? (
            <p className="text-sm text-destructive">{databaseError}</p>
          ) : (
            <Select
              value={selectedDatabase}
              onValueChange={handleDatabaseChange}
              disabled={loadingDatabases || saving || !integrationEnabled}
            >
              <SelectTrigger id="database-select" className="w-full">
                {loadingDatabases ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(WORDS.loadingDatabases)}</span>
                  </div>
                ) : (
                  <SelectValue placeholder={intl.formatMessage(WORDS.selectDatabase)} />
                )}
              </SelectTrigger>
              <SelectContent>
                {databases.map((database) => (
                  <SelectItem key={database.id} value={database.id}>
                    {database.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.destination)}</p>
        </div>
      </IntegrationSection>
      <IntegrationSection area="feedback" summary={automaticCreationLabel(intl, 'notion')}>
        <div className="space-y-3">
          <Label className="text-base font-medium">
            {intl.formatMessage(PROVIDER_WORDS.events)}
          </Label>
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.chooseEvents)}</p>
          <div className="space-y-3 pt-2">
            {EVENT_CONFIG.map((event) => (
              <div
                key={event.id}
                className="flex items-center justify-between rounded-lg border border-border/50 p-3"
              >
                <div>
                  <div className="font-medium text-sm">
                    {automaticCreationLabel(intl, 'notion')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {intl.formatMessage(event.description)}
                  </div>
                </div>
                <Switch
                  aria-label={automaticCreationLabel(intl, 'notion')}
                  checked={eventSettings[event.id] ?? false}
                  onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
                  disabled={saving || !integrationEnabled}
                />
              </div>
            ))}
          </div>
        </div>

        <OnDeleteConfig
          integrationId={integrationId}
          integrationType="notion"
          config={initialConfig}
          enabled={integrationEnabled}
        />
      </IntegrationSection>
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
            <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.pause)}</p>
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
