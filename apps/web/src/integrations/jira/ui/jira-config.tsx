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
import {
  LabelToPost,
  labelToPostSummary,
} from '@/components/admin/settings/integrations/label-to-post'
import { TicketStatusSyncConfig } from '@/components/admin/settings/integrations/ticket-status-sync-config'
import { OnDeleteConfig } from '@/components/admin/settings/integrations/on-delete-config'
import {
  fetchJiraProjectsFn,
  fetchJiraIssueTypesFn,
  type JiraProject,
  type JiraIssueType,
} from '@/integrations/jira/server/functions'
import { useIntl, type MessageDescriptor } from 'react-intl'
import { PROVIDER_WORDS } from '@/components/admin/settings/integrations/provider-words'
import { errorText } from '@/lib/client/error-text'

interface EventMapping {
  id: string
  eventType: string
  enabled: boolean
}

interface JiraConfigProps {
  integrationId: string
  initialConfig: Record<string, unknown>
  initialEventMappings: EventMapping[]
  enabled: boolean
}

const WORDS = {
  eventDescription: {
    id: 'admin.integrationProviders.jira.eventDescription',
    defaultMessage: 'Automatically create a Jira issue when new feedback is submitted',
  },
  destination: {
    id: 'admin.integrationProviders.jira.destination',
    defaultMessage: 'New feedback issues will be created in this project.',
  },
  issueTypeHint: {
    id: 'admin.integrationProviders.jira.issueTypeHint',
    defaultMessage: 'The issue type used when creating new issues from feedback.',
  },
} satisfies Record<string, MessageDescriptor>

const EVENT_CONFIG = [
  {
    id: 'post.created' as const,
    description: WORDS.eventDescription,
  },
]

function parseChannelId(channelId?: string): { projectId: string; issueTypeId: string } {
  if (!channelId || !channelId.includes(':')) {
    return { projectId: '', issueTypeId: '' }
  }
  const [projectId, issueTypeId] = channelId.split(':')
  return { projectId, issueTypeId }
}

export function JiraConfig({
  integrationId,
  initialConfig,
  initialEventMappings,
  enabled,
}: JiraConfigProps) {
  const intl = useIntl()
  const updateMutation = useUpdateIntegration()

  const { projectId: initialProjectId, issueTypeId: initialIssueTypeId } = parseChannelId(
    (initialConfig.channelId as string) || ''
  )

  const [projects, setProjects] = useState<JiraProject[]>([])
  const [loadingProjects, setLoadingProjects] = useState(false)
  const [projectError, setProjectError] = useState<string | null>(null)
  const [selectedProject, setSelectedProject] = useState(initialProjectId)

  const [issueTypes, setIssueTypes] = useState<JiraIssueType[]>([])
  const [loadingIssueTypes, setLoadingIssueTypes] = useState(false)
  const [issueTypeError, setIssueTypeError] = useState<string | null>(null)
  const [selectedIssueType, setSelectedIssueType] = useState(initialIssueTypeId)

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
      const result = await fetchJiraProjectsFn()
      setProjects(result)
    } catch {
      setProjectError(intl.formatMessage(PROVIDER_WORDS.projectsFailed))
    } finally {
      setLoadingProjects(false)
    }
  }, [intl])

  const fetchIssueTypes = useCallback(
    async (projectId: string) => {
      setLoadingIssueTypes(true)
      setIssueTypeError(null)
      try {
        const result = await fetchJiraIssueTypesFn({ data: { projectId } })
        setIssueTypes(result.filter((t: JiraIssueType) => !t.subtask))
      } catch {
        setIssueTypeError(intl.formatMessage(PROVIDER_WORDS.issueTypesFailed))
      } finally {
        setLoadingIssueTypes(false)
      }
    },
    [intl]
  )

  useEffect(() => {
    fetchProjects()
    fetchExternalStatusesFn({ data: { integrationType: 'jira' } })
      .then(setExternalStatuses)
      .catch(() => {})
  }, [fetchProjects])

  useEffect(() => {
    if (selectedProject) {
      fetchIssueTypes(selectedProject)
    }
  }, [selectedProject, fetchIssueTypes])

  const handleEnabledChange = (checked: boolean) => {
    setIntegrationEnabled(checked)
    updateMutation.mutate({ id: integrationId, enabled: checked })
  }

  const handleProjectChange = (projectId: string) => {
    setSelectedProject(projectId)
    setSelectedIssueType('')
    setIssueTypes([])
  }

  const handleIssueTypeChange = (issueTypeId: string) => {
    setSelectedIssueType(issueTypeId)
    const channelId = `${selectedProject}:${issueTypeId}`
    updateMutation.mutate(
      { id: integrationId, config: { channelId } },
      {
        onError: () => {
          setSelectedProject(initialProjectId)
          setSelectedIssueType(initialIssueTypeId)
        },
      }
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
                      <span>
                        {project.key} - {project.name}
                      </span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.destination)}</p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="issue-type-select">{intl.formatMessage(PROVIDER_WORDS.issueType)}</Label>
          {issueTypeError ? (
            <p className="text-sm text-destructive">{issueTypeError}</p>
          ) : (
            <Select
              value={selectedIssueType}
              onValueChange={handleIssueTypeChange}
              disabled={!selectedProject || loadingIssueTypes || saving || !integrationEnabled}
            >
              <SelectTrigger id="issue-type-select" className="w-full">
                {loadingIssueTypes ? (
                  <div className="flex items-center gap-2">
                    <ArrowPathIcon className="h-4 w-4 animate-spin" />
                    <span>{intl.formatMessage(PROVIDER_WORDS.loadingIssueTypes)}</span>
                  </div>
                ) : (
                  <SelectValue
                    placeholder={
                      selectedProject
                        ? intl.formatMessage(PROVIDER_WORDS.selectIssueType)
                        : intl.formatMessage(PROVIDER_WORDS.selectProjectFirst)
                    }
                  />
                )}
              </SelectTrigger>
              <SelectContent>
                {issueTypes.map((issueType) => (
                  <SelectItem key={issueType.id} value={issueType.id}>
                    {issueType.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <p className="text-xs text-muted-foreground">{intl.formatMessage(WORDS.issueTypeHint)}</p>
        </div>
      </IntegrationSection>
      <IntegrationSection
        area="feedback"
        summary={[
          automaticCreationLabel(intl, 'jira'),
          (initialConfig.labelToPost as { enabled?: boolean } | undefined)?.enabled &&
            intl.formatMessage(labelToPostSummary),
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
                  <div className="font-medium text-sm">{automaticCreationLabel(intl, 'jira')}</div>
                  <div className="text-xs text-muted-foreground">
                    {intl.formatMessage(event.description)}
                  </div>
                </div>
                <Switch
                  aria-label={automaticCreationLabel(intl, 'jira')}
                  checked={eventSettings[event.id] ?? false}
                  onCheckedChange={(checked) => handleEventToggle(event.id, checked)}
                  disabled={saving || !integrationEnabled}
                />
              </div>
            ))}
          </div>
        </div>

        <LabelToPost
          provider="jira"
          integrationId={integrationId}
          config={initialConfig}
          enabled={integrationEnabled}
        />
        <StatusSyncConfig
          integrationId={integrationId}
          integrationType="jira"
          config={initialConfig}
          enabled={integrationEnabled}
          externalStatuses={externalStatuses}
        />

        <OnDeleteConfig
          integrationId={integrationId}
          integrationType="jira"
          config={initialConfig}
          enabled={integrationEnabled}
        />
      </IntegrationSection>
      <TicketStatusSyncConfig
        integrationType="jira"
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
              {intl.formatMessage(PROVIDER_WORDS.pauseIssueSyncing, { name: 'Jira' })}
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
