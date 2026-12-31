import type { ApiAuthContext } from '@/lib/server/domains/api/auth'
import { hasApiScope } from '@/lib/shared/api-key-scopes'
import { PERMISSIONS } from '@/lib/shared/permissions'

// Billing is opt-in. In particular, a historic full-access key, a service
// key with the owner role and an OAuth grant cannot approve a charge.
export function hasBillingAccess(auth: ApiAuthContext, write: boolean) {
  const { kind, scopes } = auth.apiKey
  return (
    kind === 'personal' &&
    !!auth.scopePrincipalId &&
    auth.permissions.has(PERMISSIONS.BILLING_MANAGE) &&
    scopes != null &&
    hasApiScope(scopes, write ? 'write:billing' : 'read:billing')
  )
}
