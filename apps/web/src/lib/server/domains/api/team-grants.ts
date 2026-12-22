import { hasApiScope } from '@/lib/shared/api-key-scopes'
import { PERMISSIONS } from '@/lib/shared/permissions'
import type { ApiAuthContext } from './auth'

/**
 * Access management can delegate the person's live permissions to teammates.
 * Billing is separately consented. Handing it to someone else, including
 * through the Owner preset, also requires an explicit personal billing grant.
 */
export function teamGrantPermissions({ apiKey, permissions }: ApiAuthContext) {
  const billing = apiKey.kind === 'personal' && hasApiScope(apiKey.scopes, 'write:billing')
  return [...permissions].filter((p) => p !== PERMISSIONS.BILLING_MANAGE || billing)
}
