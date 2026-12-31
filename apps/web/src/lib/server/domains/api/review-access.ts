import { PERMISSIONS as P } from '@/lib/shared/permissions'
import {
  apiKeyHolds,
  apiScopeHeld,
  assertApiPermissions,
  assertApiScope,
  type ApiAuthContext,
} from './auth'
import type { PlanInput } from './review-contract'

// /me advertises the basic grants. Approval, status, tags and votes
// depend on individual rows and are checked when a plan is prepared.
const grants = {
  post: { read: null, permissions: [P.POST_VIEW_PRIVATE, P.POST_CREATE, P.POST_SET_AUTHOR] },
  article: { read: 'read:article', permissions: [P.HELP_CENTER_MANAGE] },
} as const
export function canReviewImport(auth: ApiAuthContext, kind: PlanInput['kind']) {
  const { read, permissions } = grants[kind]
  return (
    apiKeyHolds(auth, P.SETTINGS_MANAGE) &&
    (!read || apiScopeHeld(auth, read)) &&
    permissions.every((permission) => apiKeyHolds(auth, permission))
  )
}
export function assertImportAccess(auth: ApiAuthContext, kind: PlanInput['kind']) {
  const { read, permissions } = grants[kind]
  assertApiPermissions(auth, [P.SETTINGS_MANAGE])
  if (read) assertApiScope(auth, read)
  assertApiPermissions(auth, permissions)
}
