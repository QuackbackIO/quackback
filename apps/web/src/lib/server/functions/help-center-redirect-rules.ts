/**
 * Server Functions for Help Center redirect rules (domains/languages §2)
 *
 * @deprecated Help center redirect rules are hidden from the admin UI and
 * slated for removal. Existing rules still resolve; do not build on this.
 */

import { createServerFn } from '@tanstack/react-start'
import { z } from 'zod'
import { requireAuth } from './auth-helpers'
import { PERMISSIONS } from '@/lib/shared/permissions'
import {
  createRedirectRuleSchema,
  deleteRedirectRuleSchema,
} from '@/lib/shared/schemas/help-center'
import {
  listRedirectRules,
  createRedirectRule,
  deleteRedirectRule,
  resolveRedirectRule,
} from '@/lib/server/domains/help-center/help-center-redirect-rules.service'
import type { HcRedirectRuleId } from '@quackback/ids'

/**
 * @deprecated Removed with redirect rules.
 *
 * Public (unauthenticated) lookup used by the /hc 404 handler -- any visitor
 * can hit an unmatched /hc path and needs the same 301 an admin configured.
 */
export const resolveHelpCenterRedirectFn = createServerFn({ method: 'GET' })
  .validator(z.object({ path: z.string().min(1) }))
  .handler(async ({ data }) => {
    return resolveRedirectRule(data.path)
  })

/** @deprecated No admin UI calls this; removed with redirect rules. */
export const listRedirectRulesFn = createServerFn({ method: 'GET' })
  .validator(z.object({}))
  .handler(async () => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    return listRedirectRules()
  })

/** @deprecated No admin UI calls this; removed with redirect rules. */
export const createRedirectRuleFn = createServerFn({ method: 'POST' })
  .validator(createRedirectRuleSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    return createRedirectRule(data)
  })

/** @deprecated No admin UI calls this; removed with redirect rules. */
export const deleteRedirectRuleFn = createServerFn({ method: 'POST' })
  .validator(deleteRedirectRuleSchema)
  .handler(async ({ data }) => {
    await requireAuth({ permission: PERMISSIONS.HELP_CENTER_MANAGE })
    await deleteRedirectRule(data.id as HcRedirectRuleId)
    return { success: true }
  })
