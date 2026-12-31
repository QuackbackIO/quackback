/**
 * Azure DevOps server functions.
 * PAT-based connection (no OAuth redirect).
 */
import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { listProjects, listWorkItemTypes } from '@/integrations/azure-devops/server/api'
import type {
  AzureDevOpsProject,
  AzureDevOpsWorkItemType,
} from '@/integrations/azure-devops/server/api'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { ValidationError } from '@/lib/shared/errors'

const connectSchema = z.object({
  organizationUrl: z.string().url('Must be a valid URL'),
  pat: z.string().min(1, 'Personal Access Token is required'),
})

export const connectAzureDevOpsFn = createServerFn({ method: 'POST' })
  .validator(connectSchema)
  .handler(async ({ data }) => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { saveIntegration } = await import('@/lib/server/integrations/save')

    const auth = await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { verifyAzureDevOps } = await import('@/lib/server/integrations/direct-connection')
    const verified = await verifyAzureDevOps(data)
    await saveIntegration('azure_devops', {
      principalId: auth.principal.id,
      ...verified,
      permissions: auth.permissions,
    })
    return { success: true, organizationName: verified.config.organizationName }
  })

export const fetchAzureDevOpsProjectsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<AzureDevOpsProject[]> => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { db, integrations, eq } = await import('@/lib/server/db')
    const { getIntegrationAuth } = await import('@/lib/server/integrations/token-refresh')

    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.integrationType, 'azure_devops'),
    })

    if (!integration?.secrets || integration.status !== 'active') {
      throw new ValidationError('INTEGRATION_NOT_CONNECTED', 'Azure DevOps not connected')
    }

    const auth = await getIntegrationAuth(integration.id)
    const secrets = { accessToken: auth.accessToken }
    const config = auth.config as { organizationName?: string }
    if (!config?.organizationName) {
      throw new Error('Organization name not found in integration config')
    }

    return listProjects(secrets.accessToken, config.organizationName)
  }
)

const fetchWorkItemTypesSchema = z.object({
  project: z.string().min(1),
})

export const fetchAzureDevOpsWorkItemTypesFn = createServerFn({ method: 'POST' })
  .validator(fetchWorkItemTypesSchema)
  .handler(async ({ data }): Promise<AzureDevOpsWorkItemType[]> => {
    const { requireAuth } = await import('@/lib/server/functions/auth-helpers')
    const { db, integrations, eq } = await import('@/lib/server/db')
    const { getIntegrationAuth } = await import('@/lib/server/integrations/token-refresh')

    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })

    const integration = await db.query.integrations.findFirst({
      where: eq(integrations.integrationType, 'azure_devops'),
    })

    if (!integration?.secrets || integration.status !== 'active') {
      throw new ValidationError('INTEGRATION_NOT_CONNECTED', 'Azure DevOps not connected')
    }

    const auth = await getIntegrationAuth(integration.id)
    const secrets = { accessToken: auth.accessToken }
    const config = auth.config as { organizationName?: string }
    if (!config?.organizationName) {
      throw new Error('Organization name not found in integration config')
    }

    return listWorkItemTypes(secrets.accessToken, config.organizationName, data.project)
  })
