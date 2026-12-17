import { db } from '@/lib/server/db'
import { hasApiScope, scopeForPermission } from '@/lib/shared/api-key-scopes'
import { PERMISSIONS, PERMISSION_CATALOGUE } from '@/lib/shared/permissions'
import { ForbiddenError, NotFoundError } from '@/lib/shared/errors'
import { apiKeyHolds, apiScopeHeld, type ApiAuthContext } from './auth'
import { hasBillingAccess } from './billing-access'

// Use the data workspace TypeID across both Cloud and single-workspace hosts.
// Neither a host name nor a deployment's routing key identifies the database.
export async function apiWorkspaceId() {
  const workspace = await db.query.settings.findFirst({ columns: { id: true } })
  if (!workspace) throw new NotFoundError('WORKSPACE_NOT_FOUND', 'Workspace unavailable')
  return workspace.id
}

export async function apiIdentity(auth: ApiAuthContext) {
  const { scopes, kind } = auth.apiKey
  assertGeneralGrant(auth)
  const canManage = apiKeyHolds(auth, PERMISSIONS.SETTINGS_MANAGE)
  return {
    workspaceId: await apiWorkspaceId(),
    principalId: auth.principalId,
    scopePrincipalId: auth.scopePrincipalId ?? null,
    keyKind: kind,
    scopes,
    // These describe authority only. Individual resources can still be hidden,
    // locked, disabled, outside the actor's row scope or over quota.
    capabilities: {
      billingRead: hasBillingAccess(auth, false),
      billingManage: hasBillingAccess(auth, true),
      feedbackRead: apiKeyHolds(auth, PERMISSIONS.POST_VIEW_PRIVATE),
      ticketRead: apiKeyHolds(auth, PERMISSIONS.TICKET_VIEW),
      changelogRead: apiKeyHolds(auth, PERMISSIONS.CHANGELOG_VIEW_DRAFT),
      articleRead: hasApiScope(scopes, 'read:article'),
      articleManage: apiKeyHolds(auth, PERMISSIONS.HELP_CENTER_MANAGE),
      messengerChange: canManage && hasApiScope(scopes, 'read:settings'),
    },
  }
}

function assertGeneralGrant(auth: ApiAuthContext) {
  // Internal-only and malformed stored grants resolve to an empty set.
  if (auth.apiKey.scopes?.length === 0)
    throw new ForbiddenError('FORBIDDEN', 'A general API scope is required')
}

export function effectivePermissions(auth: ApiAuthContext) {
  assertGeneralGrant(auth)
  return PERMISSION_CATALOGUE.map(({ key, category }) => {
    const scope = scopeForPermission(key)
    return {
      permission: key,
      category,
      scope,
      permissionHeld: auth.permissions.has(key),
      scopeHeld: apiScopeHeld(auth, scope),
      allowed: apiKeyHolds(auth, key),
    }
  })
}
