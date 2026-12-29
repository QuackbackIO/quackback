import { config } from '@/lib/server/config'
import { resolveCloudConfig } from '@/lib/server/domains/settings/cloud/cloud.service'
import type { StoredCloudConfig } from '@/lib/shared/db-types'
import { parseJsonConfig } from '@/lib/server/domains/settings/settings.helpers'
import { DEFAULT_DEVELOPER_CONFIG } from '@/lib/server/domains/settings/settings.types'
import { isProvisionedWorkspace } from '@/lib/server/workspaces/provenance'
import { db } from '@/lib/server/db'
import { isEntitled } from '@/lib/server/domains/settings/cloud/entitlements'
import { hasBillingAccess } from './billing-access'
import type { ApiAuthContext } from './auth'

// Use the local deployment configuration, including Cloud workspaces with
// customer domains. No discovery request leaves the selected installation.
export async function hostingOf(stored?: StoredCloudConfig | null) {
  // A workspace remains managed even if it has no billing projection yet.
  // Provenance covers both pooled workspace scopes and dedicated ownership stamps.
  return stored?.enabled === true || (await isProvisionedWorkspace(db))
    ? ('cloud' as const)
    : ('self-hosted' as const)
}

export function keyPolicy(config: string | null) {
  return parseJsonConfig(config, DEFAULT_DEVELOPER_CONFIG).personalApiKeysEnabled === true
}

export async function workspaceFeatures(
  auth: ApiAuthContext,
  workspace: { cloud: StoredCloudConfig | null; developerConfig: string | null }
) {
  const cloud = resolveCloudConfig(workspace.cloud)
  const hosting = await hostingOf(workspace.cloud)
  const billing = cloud.enabled && !!cloud.plan
  // An API client cannot change the subscription while these changes are off.
  const billingChanges = billing && config.apiBillingChanges && hasBillingAccess(auth, true)
  return {
    protocol: 1 as const,
    hosting,
    browserLogin: keyPolicy(workspace.developerConfig),
    billing,
    canUpgrade: billingChanges && cloud.canUpgrade === true,
    canManageBilling: billingChanges && cloud.canManageBilling === true,
    // Return effective feature grants separately from the actor's permissions.
    // Do not expose customer, subscription or invoice details here.
    entitlements: {
      apiAccess: isEntitled(cloud, 'apiAccess'),
      webhooks: isEntitled(cloud, 'webhooks'),
      workflows: isEntitled(cloud, 'workflows'),
      aiAssistant: isEntitled(cloud, 'aiAssistant'),
      aiDrafts: isEntitled(cloud, 'aiDrafts'),
      auditLog: isEntitled(cloud, 'auditLog'),
    },
  }
}
