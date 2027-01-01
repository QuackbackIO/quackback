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
import { fetchAsanaProjectsFn, type AsanaProject } from '@/integrations/asana/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface AsanaConfigProps {
  integrationId: string
  initialConfig: Record<string, unknown>
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventDescription: {
    id: 'admin.integrationProviders.asana.eventDescription',
    defaultMessage: 'Automatically create an Asana task when new feedback is submitted',
  },
  destination: {
    id: 'admin.integrationProviders.asana.destination',
    defaultMessage: 'New feedback tasks will be created in this project.',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    description: WORDS.eventDescription,
  },
]

export function AsanaConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: AsanaConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()
  const [projects, setProjects] = useState<AsanaProject[]>([])
  const [loadingProjects, setLoadingProjects] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [selectedProject, setSelectedProject] = useState((initialConfig.channelId as string) || '')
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

  const fetchProjects = useCallback(async () => {
    setLoadingProjects(true)
    setProjectError(null)
    try {
      const result = await fetchAsanaProjectsFn()
      setProjects(result)
    } catch {
      setProjectError(intl.formatMessage(PROVIDER_WORDS.projectsFailed))
    } finally {
      setLoadingProjects(false)
    }
  }, [intl])

  useEffect(() => {
    fetchProjects()
    fetchExternalStatusesFn({ data: { integrationType: 'asana' } })
      .then(setExternalStatuses)
      .catch(() => {})
  }, [fetchProjects])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleProjectChange = (projectId: string) => {
    updateMutation.mutate(
      { id: integrationId, config: { channelId: projectId } },
      { onSuccess: () => setSelectedProject(projectId) }
    )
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
          projects.find((p) => p.id === selectedProject)?.name ||
          intl.formatMessage(PROVIDER_WORDS.selectProject)
        }
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="project-select">{intl.formatMessage(PROVIDER_WORDS.project)}</Label>
            <Button
              variant="ghost"
              size="sm"
              onClick={fetchProjects}
              disabled={loadingProjects}
              className="h-8 gap-1.5 text-xs"
            >
              <ArrowPathIcon className={`h-3.5 w-3.5 ${loadingProjects ? 'animate-spin' : ''}`} />
              {intl.formatMessage(PROVIDER_WORDS.refresh)}
            </Button>
          </div>
          {projectError ? (
            <p className="text-sm text-destructive">{projectError}</p>
          ) : (
            <Select
              value={selectedProject}
              onValueChange={handleProjectChange}
              disabled={loadingProjects || saving || !integrationEnabled}
            >
              <SelectTrigger id="project-select" className="w-full">
                {loadingProjects ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(PROVIDER_WORDS.loadingProjects)}</span>
                  </div>
                ) : (
                  <SelectValue placeholder={intl.formatMessage(PROVIDER_WORDS.selectProject)} />
                )}
              </SelectTrigger>
              <SelectContent>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    <div className="flex items-center gap-2">
                      <FolderIcon className="h-3.5 w-3.5 text-muted-foreground" />
                      <span>{project.name}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.destination)}</p>
        </div>
      </IntegrationSection>
      <IntegrationSection area="feedback" summary={automaticCreationLabel(intl, 'asana')}>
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
                  <div className="font-medium text-sm">{automaticCreationLabel(intl, 'asana')}</div>
                  <div className="text-xs text-muted-foreground">
                    {intl.formatMessage(event.description)}
                  </div>
                </div>
                <Switch
                  aria-label={automaticCreationLabel(intl, 'asana')}
                  checked={eventSettings[event.id] ?? false}
                  onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
                  disabled={saving || !integrationEnabled}
                />
              </div>
            ))}
          </div>
        </div>

        <StatusSyncConfig
          integrationId={integrationId}
          integrationType="asana"
          config={initialConfig}
          enabled={integrationEnabled}
          externalStatuses={externalStatuses}
        />

        <OnDeleteConfig
          integrationId={integrationId}
          integrationType="asana"
          config={initialConfig}
          enabled={integrationEnabled}
        />
      </IntegrationSection>
      <TicketStatusSyncConfig
        integrationType="asana"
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
              {intl.formatMessage(PROVIDER_WORDS.pauseTaskSyncing, { name: 'Asana' })}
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
