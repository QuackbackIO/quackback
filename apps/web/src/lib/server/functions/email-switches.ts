/**
 * Workspace email switches (Settings > Email): list every email with whether
 * it is on, and turn a switchable one on or off. Each switch is changed by its
 * module's permission or settings.manage; the domain module enforces it.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { requireAuth, assertAnyPermission } from './auth-helpers'
import { actorFromAuth } from '@/lib/server/audit/log'
import { EMAIL_SWITCH_READ_PERMISSIONS } from '@/lib/shared/email-switch-permissions'
import type { PermissionKey } from '@/lib/shared/permissions'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'email-switches-fn' })

export const getEmailSwitchesFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('get email switches')
  const auth = await requireAuth()
  assertAnyPermission(auth, EMAIL_SWITCH_READ_PERMISSIONS)
  const { listEmailSwitches } =
    await import('@/lib/server/domains/settings/settings.email-switches')
  return await listEmailSwitches({
    holds: (permission: PermissionKey) => auth.permissions.includes(permission),
    auditActor: actorFromAuth(auth),
  })
})

const setEmailPurposeOnSchema = z.object({
  purposeId: z.string().min(1).max(100),
  on: z.boolean(),
})

export const setEmailPurposeOnFn = createServerFn({ method: 'POST' })
  .validator(setEmailPurposeOnSchema)
  .handler(async ({ data }) => {
    log.info({ purpose: data.purposeId, on: data.on }, 'set email switch')
    const auth = await requireAuth()
    assertAnyPermission(auth, EMAIL_SWITCH_READ_PERMISSIONS)
    const { setEmailPurposeOn } =
      await import('@/lib/server/domains/settings/settings.email-switches')
    return await setEmailPurposeOn(
      {
        holds: (permission: PermissionKey) => auth.permissions.includes(permission),
        auditActor: actorFromAuth(auth),
      },
      data
    )
  })
