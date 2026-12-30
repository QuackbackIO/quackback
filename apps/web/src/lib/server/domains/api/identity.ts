import { canExportWorkspace } from '@/lib/shared/workspace-export-access'
import { canReviewImport } from './review-access'
import { hasBillingAccess } from './billing-access'
import { workspaceFeatures } from './hosting'
import { assetUploadLimits } from './asset-upload-limits'
import { APP_VERSION, db } from '@/lib/server/db'
import { hasApiScope, scopeForPermission } from '@/lib/shared/api-key-scopes'
import { PERMISSIONS, PERMISSION_CATALOGUE } from '@/lib/shared/permissions'
import { ForbiddenError, NotFoundError } from '@/lib/shared/errors'
import { apiKeyHolds, apiScopeHeld, type ApiAuthContext } from './auth'

// Raise the revision only when the CLI must behave differently, never for additive fields.
const API_REVISION = 1
const MIN_CLI_VERSION = '0.1.0-0'

// Use the data workspace TypeID across both Cloud and single-workspace hosts.
// Neither a host name nor a deployment's routing key identifies the database.
export async function apiWorkspaceId() {
  const workspace = await db.query.settings.findFirst({ columns: { id: true } })
  if (!workspace) throw new NotFoundError('WORKSPACE_NOT_FOUND', 'Workspace not found')
  return workspace.id
}

export async function apiIdentity(auth: ApiAuthContext) {
  const { scopes, kind } = auth.apiKey
  assertGeneralGrant(auth)
  const canManage = apiKeyHolds(auth, PERMISSIONS.SETTINGS_MANAGE)
  const importDrafts = canReviewImport(auth, 'article')
  const workspace = await db.query.settings.findFirst({
    columns: { id: true, name: true, developerConfig: true, cloud: true },
  })
  if (!workspace) throw new NotFoundError('WORKSPACE_NOT_FOUND', 'Workspace not found')
  return {
    workspaceId: workspace.id,
    workspaceName: workspace.name,
    api: { revision: API_REVISION, appVersion: APP_VERSION, minCliVersion: MIN_CLI_VERSION },
    assetUploadLimits,
    deployment: await workspaceFeatures(auth, workspace),
    principalId: auth.principalId,
    scopePrincipalId: auth.scopePrincipalId ?? null,
    keyKind: kind,
    scopes,
    // These describe authority only. Individual resources can still be hidden,
    // locked, disabled, outside the actor's row scope or over quota.
    capabilities: {
      exportRead: apiScopeHeld(auth, 'read:exports') && canExportWorkspace(auth.permissions),
      exportCreate: apiScopeHeld(auth, 'write:exports') && canExportWorkspace(auth.permissions),
      billingRead: hasBillingAccess(auth, false),
      billingManage: hasBillingAccess(auth, true),
      feedbackRead: apiKeyHolds(auth, PERMISSIONS.POST_VIEW_PRIVATE),
      ticketRead: apiKeyHolds(auth, PERMISSIONS.TICKET_VIEW),
      changelogRead: apiKeyHolds(auth, PERMISSIONS.CHANGELOG_VIEW_DRAFT),
      workflowRevisions:
        apiKeyHolds(auth, PERMISSIONS.WORKFLOW_MANAGE) && apiScopeHeld(auth, 'write:settings'),
      inboundAddresses:
        apiKeyHolds(auth, PERMISSIONS.CHANNEL_ACCOUNT_MANAGE) && apiScopeHeld(auth, 'write:access'),
      changelogDelivery: apiKeyHolds(auth, PERMISSIONS.CHANGELOG_MANAGE),
      articleTargeting: apiKeyHolds(auth, PERMISSIONS.HELP_CENTER_MANAGE),
      changelogPublish: apiKeyHolds(auth, PERMISSIONS.CHANGELOG_MANAGE),
      // The article listing is gated by the read scope. Visibility is resolved per article.
      articleRead: hasApiScope(scopes, 'read:article'),
      articleManage: apiKeyHolds(auth, PERMISSIONS.HELP_CENTER_MANAGE),
      messengerChange: canManage && hasApiScope(scopes, 'read:settings'),
      importPosts: canReviewImport(auth, 'post'),
      importDrafts,
      importWebsite: importDrafts,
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
