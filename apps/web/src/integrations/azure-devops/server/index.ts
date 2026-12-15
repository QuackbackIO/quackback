import { channelDestination } from '@/lib/server/integrations/destination'
import type { IntegrationDefinition } from '@/lib/server/integrations/types'
import { fetchAzureDevOpsStatuses } from '@/integrations/azure-devops/server/statuses'
import { azureDevOpsHook } from '@/integrations/azure-devops/server/hook'
import { azureDevOpsInboundHandler } from '@/integrations/azure-devops/server/inbound'
import { azureDevOpsIssues, searchIssues } from '@/integrations/azure-devops/server/issues'
import { listProjects, listWorkItemTypes } from '@/integrations/azure-devops/server/api'
import { azureDevOpsCatalog } from '@/integrations/azure-devops/server/catalog'

export const azureDevOpsIntegration: IntegrationDefinition = {
  id: 'azure_devops',
  destination: channelDestination(['organizationName', 'projectId']),
  catalog: azureDevOpsCatalog,
  // No OAuth — Azure DevOps uses Personal Access Tokens
  hook: azureDevOpsHook,
  inbound: azureDevOpsInboundHandler,
  issues: azureDevOpsIssues,
  externalLinks: { search: searchIssues },
  linkedItems: true,
  webhookRegistration: 'manual',
  listExternalStatuses: fetchAzureDevOpsStatuses,
  destinations: {
    project: {
      label: 'Project',
      list: async ({ accessToken, config }) => {
        const organizationName = config.organizationName as string
        const projects = await listProjects(accessToken, organizationName)
        // channelId is composed as "projectName:workItemType", so the
        // destination id must be the project NAME, not its GUID.
        return projects.map((p) => ({ id: p.name, name: p.name }))
      },
    },
    'work-item-type': {
      label: 'Work item type',
      childOf: 'project',
      list: async ({ accessToken, config, parentId }) => {
        if (!parentId) return []
        const organizationName = config.organizationName as string
        // parentId is the project NAME (what listWorkItemTypes expects).
        const types = await listWorkItemTypes(accessToken, organizationName, parentId)
        return types.map((t) => ({ id: t.name, name: t.name }))
      },
    },
  },
  platformCredentials: [],
}
