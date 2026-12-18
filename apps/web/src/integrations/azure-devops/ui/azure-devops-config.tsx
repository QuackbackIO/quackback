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
  fetchAzureDevOpsProjectsFn,
  fetchAzureDevOpsWorkItemTypesFn,
} from '@/integrations/azure-devops/server/functions'
import type { AzureDevOpsProject, AzureDevOpsWorkItemType } from '@/lib/shared/integration-types'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface AzureDevOpsConfigProps {
  integrationId: string
  initialConfig: Record<string, unknown>
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventLabel: {
    id: 'admin.integrationProviders.azureDevOps.eventLabel',
    defaultMessage: 'Create work item from new feedback',
  },
  eventDescription: {
    id: 'admin.integrationProviders.azureDevOps.eventDescription',
    defaultMessage: 'Automatically create an Azure DevOps work item when new feedback is submitted',
  },
  typesFailed: {
    id: 'admin.integrationProviders.azureDevOps.typesFailed',
    defaultMessage: 'Failed to load work item types. Please try again.',
  },
  pause: {
    id: 'admin.integrationProviders.azureDevOps.pause',
    defaultMessage: 'Turn off to pause all Azure DevOps work item creation',
  },
  destination: {
    id: 'admin.integrationProviders.azureDevOps.destination',
    defaultMessage: 'New work items will be created in this project.',
  },
  type: { id: 'admin.integrationProviders.azureDevOps.type', defaultMessage: 'Work item type' },
  loadingTypes: {
    id: 'admin.integrationProviders.azureDevOps.loadingTypes',
    defaultMessage: 'Loading work item types…',
  },
  selectType: {
    id: 'admin.integrationProviders.azureDevOps.selectType',
    defaultMessage: 'Select a work item type',
  },
  typeHint: {
    id: 'admin.integrationProviders.azureDevOps.typeHint',
    defaultMessage: 'The work item type used when creating items from feedback.',
  },
  chooseEvents: {
    id: 'admin.integrationProviders.azureDevOps.chooseEvents',
    defaultMessage: 'Choose which events trigger work item creation',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    description: WORDS.eventDescription,
  },
]

function parseChannelId(channelId?: string): { projectName: string; workItemType: string } {
  if (!channelId || !channelId.includes(':')) {
    return { projectName: '', workItemType: '' }
  }
  const [projectName, workItemType] = channelId.split(':')
  return { projectName, workItemType }
}

export function AzureDevOpsConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: AzureDevOpsConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()

  const { projectName: initialProjectName, workItemType: initialWorkItemType } = parseChannelId(
    (initialConfig.channelId as string) || ''
  )

  const [projects, setProjects] = useState<AzureDevOpsProject[]>([])
  const [loadingProjects, setLoadingProjects] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [selectedProject, setSelectedProject] = useState(initialProjectName)

  const [workItemTypes, setWorkItemTypes] = useState<AzureDevOpsWorkItemType[]>([])
  const [loadingWorkItemTypes, setLoadingWorkItemTypes] = useState(false)
  const [workItemTypeError, setWorkItemTypeError] = useState<string | null>(null)
  const [selectedWorkItemType, setSelectedWorkItemType] = useState(initialWorkItemType)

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
      const result = await fetchAzureDevOpsProjectsFn()
      setProjects(result)
    } catch {
      setProjectError(intl.formatMessage(PROVIDER_WORDS.projectsFailed))
    } finally {
      setLoadingProjects(false)
    }
  }, [intl])

  const fetchWorkItemTypes = useCallback(
    async (project: string) => {
      setLoadingWorkItemTypes(true)
      setWorkItemTypeError(null)
      try {
        const result = await fetchAzureDevOpsWorkItemTypesFn({ data: { project } })
        setWorkItemTypes(result)
      } catch {
        setWorkItemTypeError(intl.formatMessage(WORDS.typesFailed))
      } finally {
        setLoadingWorkItemTypes(false)
      }
    },
    [intl]
  )

  useEffect(() => {
    fetchProjects()
    fetchExternalStatusesFn({ data: { integrationType: 'azure_devops' } })
      .then(setExternalStatuses)
      .catch(() => {})
  }, [fetchProjects])

  useEffect(() => {
    if (selectedProject) {
      fetchWorkItemTypes(selectedProject)
    }
  }, [selectedProject, fetchWorkItemTypes])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleProjectChange = (projectName: string) => {
    setSelectedProject(projectName)
    setSelectedWorkItemType('')
    setWorkItemTypes([])
  }

  const handleWorkItemTypeChange = (workItemType: string) => {
    setSelectedWorkItemType(workItemType)
    const channelId = `${selectedProject}:${workItemType}`
    updateMutation.mutate({ id: integrationId, config: { channelId } })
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
          [selectedProject, selectedWorkItemType].filter(Boolean).join(' · ') ||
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
                  <SelectItem key={project.id} value={project.name}>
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

        <div className="space-y-2">
          <Label htmlFor="work-item-type-select">{intl.formatMessage(WORDS.type)}</Label>
          {workItemTypeError ? (
            <p className="text-sm text-destructive">{workItemTypeError}</p>
          ) : (
            <Select
              value={selectedWorkItemType}
              onValueChange={handleWorkItemTypeChange}
              disabled={!selectedProject || loadingWorkItemTypes || saving || !integrationEnabled}
            >
              <SelectTrigger id="work-item-type-select" className="w-full">
                {loadingWorkItemTypes ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(WORDS.loadingTypes)}</span>
                  </div>
                ) : (
                  <SelectValue
                    placeholder={
                      selectedProject
                        ? intl.formatMessage(WORDS.selectType)
                        : intl.formatMessage(PROVIDER_WORDS.selectProjectFirst)
                    }
                  />
                )}
              </SelectTrigger>
              <SelectContent>
                {workItemTypes.map((type) => (
                  <SelectItem key={type.name} value={type.name}>
                    {type.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.typeHint)}</p>
        </div>
      </IntegrationSection>
      <IntegrationSection area="feedback" summary={automaticCreationLabel(intl, 'azure_devops')}>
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
                    {automaticCreationLabel(intl, 'azure_devops')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {intl.formatMessage(event.description)}
                  </div>
                </div>
                <Switch
                  aria-label={automaticCreationLabel(intl, 'azure_devops')}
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
          integrationType="azure_devops"
          config={initialConfig}
          enabled={integrationEnabled}
          externalStatuses={externalStatuses}
          isManual={true}
        />

        <OnDeleteConfig
          integrationId={integrationId}
          integrationType="azure_devops"
          config={initialConfig}
          enabled={integrationEnabled}
        />
      </IntegrationSection>
      <TicketStatusSyncConfig
        integrationType="azure_devops"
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
