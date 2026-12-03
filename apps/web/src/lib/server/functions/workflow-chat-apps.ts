/**
 * The chat apps a status workflow's "Post to a chat channel" step can use.
 * Its own module, read only by the workflow builder, so the workflows route
 * loaders (which stay in the entry chunk) never carry its stub.
 */
import { createServerFn } from '@tanstack/react-start'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { requireAuth } from './auth-helpers'

export interface WorkflowChatAppDTO {
  integrationId: string
  type: string
  channels: string[]
}

/**
 * The connected chat apps, with the channels each already posts to. Needs
 * integration.manage, like choosing a channel for an app's notifications.
 */
export const listWorkflowChatAppsFn = createServerFn({ method: 'GET' }).handler(
  async (): Promise<WorkflowChatAppDTO[]> => {
    await requireAuth({ permission: PERMISSIONS.INTEGRATION_MANAGE })
    const { listChatStepApps } =
      await import('@/lib/server/domains/workflows/status-action.executor')
    return listChatStepApps()
  }
)
