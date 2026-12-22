import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { PERMISSIONS } from '@/lib/shared/permissions'
import { requireAuth } from './auth-helpers'

export const listOwnerWorkspacesFn = createServerFn({ method: 'GET' }).handler(async () => {
  const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  try {
    const { ownedWorkspaces } = await import('@/lib/server/domains/settings/cloud/owner-access')
    return await ownedWorkspaces(auth)
  } catch (error) {
    const { ControlPlaneUnavailableError } = await import('@/lib/server/control-plane/client')
    if (error instanceof ControlPlaneUnavailableError) return []
    throw error
  }
})

export const openOwnerWorkspaceFn = createServerFn({ method: 'POST' })
  .validator(z.object({ instanceId: z.string().trim().min(1) }).strict())
  .handler(async ({ data }) => {
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { ownerHandoff } = await import('@/lib/server/domains/settings/cloud/owner-access')
    return ownerHandoff(auth, data.instanceId)
  })
