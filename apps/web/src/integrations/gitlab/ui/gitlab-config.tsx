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
import {
  StatusSyncConfig,
  type ExternalStatus,
} from '@/components/admin/settings/integrations/status-sync-config'
import { TicketStatusSyncConfig } from '@/components/admin/settings/integrations/ticket-status-sync-config'
import { fetchExternalStatusesFn } from '@/lib/server/functions/external-statuses'
import { fetchGitLabProjectsFn, type GitLabProject } from '@/integrations/gitlab/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface GitLabConfigProps {
  integrationId: string
  initialConfig: { channelId?: string }
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventDescription: {
    id: 'admin.integrationProviders.gitlab.eventDescription',
    defaultMessage: 'Create GitLab issues when users submit new feedback',
  },
  project: { id: 'admin.integrationProviders.gitlab.project', defaultMessage: 'GitLab Project' },
  destination: {
    id: 'admin.integrationProviders.gitlab.destination',
    defaultMessage: 'Issues will be created in this project when new feedback is submitted.',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    description: WORDS.eventDescription,
  },
]

export function GitLabConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: GitLabConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()
  const [projects, setProjects] = useState<GitLabProject[]>([])
  const [loadingProjects, setLoadingProjects] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [selectedProject, setSelectedProject] = useState(initialConfig.channelId || '')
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
      const result = await fetchGitLabProjectsFn()
      setProjects(result)
    } catch {
      setProjectError(intl.formatMessage(PROVIDER_WORDS.projectsFailed))
    } finally {
      setLoadingProjects(false)
    }
  }, [intl])

  const fetchStatuses = useCallback(async () => {
    try {
      const statuses = await fetchExternalStatusesFn({ data: { integrationType: 'gitlab' } })
      setExternalStatuses(statuses)
    } catch {
      // Non-critical — status mapping just won't show options
    }
  }, [])

  useEffect(() => {
    fetchProjects()
    fetchStatuses()
  }, [fetchProjects, fetchStatuses])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleProjectChange = (projectId: string) => {
    setSelectedProject(projectId)
    updateMutation.mutate({ id: integrationId, config: { channelId: projectId } })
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
          projects.find((p) => String(p.id) === selectedProject)?.name ||
          intl.formatMessage(PROVIDER_WORDS.selectProject)
        }
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <Label htmlFor="project-select">{intl.formatMessage(WORDS.project)}</Label>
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
                  <SelectItem key={project.id} value={String(project.id)}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.destination)}</p>
        </div>
      </IntegrationSection>
      <IntegrationSection area="feedback" summary={automaticCreationLabel(intl, 'gitlab')}>
        <div className="space-y-3">
          <Label className="text-base font-medium">
            {intl.formatMessage(PROVIDER_WORDS.events)}
          </Label>
          <p className="text-xs text-muted-foreground">
            {intl.formatMessage(PROVIDER_WORDS.chooseProviderEvents, { name: 'GitLab' })}
          </p>
          <div className="space-y-3 pt-2">
            {EVENT_CONFIG.map((event) => (
              <div
                key={event.id}
                className="flex items-center justify-between rounded-lg border border-border/50 p-3"
              >
                <div>
                  <div className="font-medium text-sm">
                    {automaticCreationLabel(intl, 'gitlab')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {intl.formatMessage(event.description)}
                  </div>
                </div>
                <Switch
                  aria-label={automaticCreationLabel(intl, 'gitlab')}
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
          integrationType="gitlab"
          config={initialConfig}
          enabled={integrationEnabled}
          externalStatuses={externalStatuses}
          isManual
        />

        <OnDeleteConfig
          integrationId={integrationId}
          integrationType="gitlab"
          config={initialConfig}
          enabled={integrationEnabled}
        />
      </IntegrationSection>
      <TicketStatusSyncConfig
        integrationType="gitlab"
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
              {intl.formatMessage(PROVIDER_WORDS.pauseSynchronization, { name: 'GitLab' })}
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
