import { z } from 'zod'
import { boardIdSchema } from '@quackback/ids/zod'
import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { statusRuleSchema } from '@/lib/shared/status-rules'
import { customerFieldPermissions, storedCustomerFields } from '@/lib/shared/customer-fields'
import { hasStatusAuthority } from './sync-permissions'

const boardRules = z.array(statusRuleSchema)
const labelRule = z.object({
  enabled: z.literal(true),
  label: z.string().trim().min(1).max(80),
  boardId: boardIdSchema,
})

// Provider configuration is not a dashboard response contract. It may
// include persisted tokens and webhook addresses in ordinary string fields.
export function dashboardConfig(
  config: Record<string, unknown>,
  permissions: readonly PermissionKey[],
  manual: boolean
) {
  const result: Record<string, unknown> = {}
  for (const key of [
    'organizationName',
    'teamId',
    'projectId',
    'issueTypeId',
    'boardId',
    'spaceId',
    'scopes',
    'statusSyncEnabled',
    'onDeleteAction',
    'webhookSecretFromProvider',
    'outgoingEnabled',
  ]) {
    if (Object.hasOwn(config, key)) result[key] = config[key]
  }
  // Reopen the editor with saved mappings only for teammates who can
  // manage them. Keep job IDs and provider-specific fields on the server.
  if (
    permissions.includes(PERMISSIONS.INTEGRATION_MANAGE) &&
    customerFieldPermissions.every((permission) => permissions.includes(permission))
  ) {
    const saved = storedCustomerFields.safeParse(config.fieldSync)
    if (saved.success) {
      const { matchBy, fields, lastSyncedAt } = saved.data
      result.fieldSync = { matchBy, fields, ...(lastSyncedAt ? { lastSyncedAt } : {}) }
    }
  }
  if (typeof config.channelId === 'string' && !config.channelId.includes('://'))
    result.channelId = config.channelId
  if (config.externalWebhookId) result.externalWebhookId = true
  // The dashboard may turn a label rule off without creating a post. Only
  // operators who can create posts get the editable label and target.
  const label = labelRule.safeParse(config.labelToPost)
  if (label.success)
    result.labelToPost = permissions.includes(PERMISSIONS.POST_CREATE)
      ? label.data
      : { enabled: true }
  if (hasStatusAuthority(permissions)) {
    // An empty rules array is an explicit override of the legacy maps.
    // Never render a lossy fallback in place of the active board rules.
    if (Object.hasOwn(config, 'statusRules')) {
      const parsed = boardRules.safeParse(config.statusRules)
      result.statusRules = parsed.success ? parsed.data : []
    }
    for (const key of [
      'statusMappings',
      'pushStatusMappings',
      'ticketStatusMappings',
      'ticketPushStatusMappings',
    ]) {
      if (Object.hasOwn(config, key)) result[key] = config[key]
    }
    if (manual && config.statusSyncEnabled === true && typeof config.webhookSecret === 'string')
      result.webhookSecret = config.webhookSecret
  }
  return result as Record<string, string | number | boolean | null>
}
