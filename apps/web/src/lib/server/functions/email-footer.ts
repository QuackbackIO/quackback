/**
 * The workspace email footer (Settings > Email > Sender): read it and change
 * it. Needs settings.manage; the domain module enforces it again and audits
 * each change.
 */
import { z } from 'zod'
import { createServerFn } from '@tanstack/react-start'
import { requireAuth } from './auth-helpers'
import { actorFromAuth } from '@/lib/server/audit/log'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { logger } from '@/lib/server/logger'

const log = logger.child({ component: 'email-footer-fn' })

/** The session as the caller the domain module acts for. */
function callerFrom(auth: Awaited<ReturnType<typeof requireAuth>>) {
  return {
    holds: (permission: PermissionKey) => auth.permissions.includes(permission),
    auditActor: actorFromAuth(auth),
  }
}

export const getEmailFooterFn = createServerFn({ method: 'GET' }).handler(async () => {
  log.debug('get email footer')
  const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
  const { getEmailFooter } = await import('@/lib/server/domains/settings/settings.email-footer')
  return await getEmailFooter(callerFrom(auth))
})

// The cap itself is the domain's (a typed, readable refusal); this only keeps
// an absurd body out.
const setEmailFooterSchema = z.object({ footer: z.string().max(5000) })

export const setEmailFooterFn = createServerFn({ method: 'POST' })
  .validator(setEmailFooterSchema)
  .handler(async ({ data }) => {
    log.info({ length: data.footer.length }, 'set email footer')
    const auth = await requireAuth({ permission: PERMISSIONS.SETTINGS_MANAGE })
    const { setEmailFooter } = await import('@/lib/server/domains/settings/settings.email-footer')
    return await setEmailFooter(callerFrom(auth), data)
  })
