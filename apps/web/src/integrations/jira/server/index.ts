import { ValidationError } from '@/lib/shared/errors'
import { channelDestination } from '@/lib/server/integrations/destination'
import type { IntegrationDefinition } from '@/lib/server/integrations/types'
import { fetchJiraStatuses } from '@/integrations/jira/server/statuses'
import {
  registerJiraWebhook,
  deleteJiraWebhook,
  jiraProjectRef,
} from '@/integrations/jira/server/webhook-registration'
import { jiraHook } from '@/integrations/jira/server/hook'
import { jiraInboundHandler } from '@/integrations/jira/server/inbound'
import { jiraIssues, searchIssues } from '@/integrations/jira/server/issues'
import { listJiraProjects, listJiraIssueTypes } from '@/integrations/jira/server/projects'
import {
  getJiraOAuthUrl,
  exchangeJiraCode,
  refreshJiraToken,
} from '@/integrations/jira/server/oauth'
import { jiraCatalog } from '@/integrations/jira/server/catalog'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'jira' })

export const jiraIntegration: IntegrationDefinition = {
  id: 'jira',
  destination: channelDestination(['cloudId', 'siteUrl']),
  catalog: jiraCatalog,
  oauth: {
    stateType: 'jira_oauth',
    buildAuthUrl: getJiraOAuthUrl,
    exchangeCode: exchangeJiraCode,
  },
  hook: jiraHook,
  inbound: jiraInboundHandler,
  issues: jiraIssues,
  externalLinks: { search: searchIssues },
  linkedItems: true,
  webhookRegistration: {
    register: async ({ accessToken, config, callbackUrl }) => {
      const cloudId = config.cloudId as string
      if (!cloudId) throw new Error('No Jira Cloud ID configured')
      const projectRef = jiraProjectRef(config.channelId)
      if (!projectRef)
        throw new ValidationError('INTEGRATION_TARGET_REQUIRED', 'No Jira project configured')
      const result = await registerJiraWebhook(
        accessToken,
        cloudId,
        callbackUrl,
        projectRef,
        (config.labelToPost as { enabled?: boolean } | undefined)?.enabled
      )
      return { externalWebhookId: result.webhookId }
    },
    unregister: async ({ accessToken, config, externalWebhookId }) => {
      const cloudId = config.cloudId as string
      if (cloudId) await deleteJiraWebhook(accessToken, cloudId, externalWebhookId)
    },
  },
  listExternalStatuses: fetchJiraStatuses,
  destinations: {
    project: {
      label: 'Project',
      list: async ({ accessToken, config }) => {
        const cloudId = config.cloudId as string
        const projects = await listJiraProjects(accessToken, cloudId)
        return projects.map((p) => ({ id: p.id, name: p.name }))
      },
    },
    'issue-type': {
      label: 'Issue type',
      childOf: 'project',
      list: async ({ accessToken, config, parentId }) => {
        if (!parentId) return []
        const cloudId = config.cloudId as string
        const issueTypes = await listJiraIssueTypes(accessToken, cloudId, parentId)
        return issueTypes.map((it) => ({ id: it.id, name: it.name }))
      },
    },
  },
  refreshToken: refreshJiraToken,
  platformCredentials: [
    {
      key: 'clientId',
      label: 'Client ID',
      sensitive: false,
      helpUrl: 'https://developer.atlassian.com/console/myapps/',
    },
    {
      key: 'clientSecret',
      label: 'Client Secret',
      sensitive: true,
      helpUrl: 'https://developer.atlassian.com/console/myapps/',
    },
  ],
  async onDisconnect() {
    log.info('integration disconnected, no token revocation available')
  },
}
