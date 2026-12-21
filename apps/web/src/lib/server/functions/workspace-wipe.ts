import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { assertDashboardScope, requireAuth } from './auth-helpers'
import { ControlPlaneUnavailableError } from '@/lib/server/control-plane/client'
import { ConflictError, ForbiddenError } from '@/lib/shared/errors'

async function cloudBillingOn(): Promise<boolean> {
  const { getCloudConfig } = await import('@/lib/server/domains/settings/cloud/cloud.service')
  const cloud = await getCloudConfig()
  return cloud.enabled && (cloud.canUpgrade || cloud.canManageBilling)
}

export const previewWorkspaceDeletionFn = createServerFn({ method: 'GET' }).handler(async () => {
  const auth = await requireAuth()
  assertDashboardScope(auth)
  if (!(await cloudBillingOn())) {
    throw new ForbiddenError(
      'CLOUD_ACTIONS_UNAVAILABLE',
      'Cloud workspace actions are not available'
    )
  }
  const { requireVerifiedOwner } = await import('@/lib/server/domains/settings/cloud/owner-access')
  await requireVerifiedOwner(auth)
  const { previewWorkspaceDeletion } = await import('@/lib/server/control-plane/client')
  try {
    return await previewWorkspaceDeletion()
  } catch (error) {
    if (error instanceof ControlPlaneUnavailableError) return null
    throw error
  }
})

export const wipeCloudWorkspaceFn = createServerFn({ method: 'POST' })
  .validator(z.object({ confirm: z.literal('wipe') }).strict())
  .handler(async ({ data }) => {
    const auth = await requireAuth()
    assertDashboardScope(auth)
    if (!(await cloudBillingOn())) {
      throw new ForbiddenError(
        'CLOUD_ACTIONS_UNAVAILABLE',
        'Cloud workspace actions are not available'
      )
    }
    const { requireVerifiedOwner } =
      await import('@/lib/server/domains/settings/cloud/owner-access')
    await requireVerifiedOwner(auth)
    const { wipeCloudWorkspace } = await import('@/lib/server/control-plane/client')
    try {
      await wipeCloudWorkspace()
    } catch (error) {
      if (error instanceof ControlPlaneUnavailableError) {
        if (
          error.status === 409 &&
          (error.message === 'billing_stop_failed' || error.message === 'open_invoice')
        ) {
          return { wiped: false, reason: error.message } as const
        }
        if (error.message.includes('already_deleted')) {
          throw new ConflictError(
            'WORKSPACE_ALREADY_DELETED',
            'This workspace is already deleted',
            error
          )
        }
        if (error.message.includes('not_owner')) {
          throw new ForbiddenError(
            'NOT_WORKSPACE_OWNER',
            'Only the owner can wipe this workspace',
            error
          )
        }
      }
      throw error
    }
    const raw = process.env.QUACKBACK_CONTROL_PLANE_URL
    const dashboardUrl =
      raw && raw.startsWith('https://') ? `${raw.replace(/\/$/, '')}/dashboard` : '/'
    return { wiped: true as const, confirm: data.confirm, dashboardUrl }
  })
