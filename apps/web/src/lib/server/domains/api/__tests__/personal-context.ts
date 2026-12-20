import { createId } from '@quackback/ids'
import type { PermissionKey } from '@/lib/shared/permissions'
import type { ApiKeyScope } from '@/lib/shared/api-key-scopes'
import type { ApiAuthContext } from '../auth'

export function personalContext(
  scopes: ApiKeyScope[],
  ...permissions: PermissionKey[]
): ApiAuthContext {
  const principalId = createId('principal')
  const scopePrincipalId = createId('principal')
  return {
    apiKey: {
      id: createId('api_key'),
      name: 'Test key',
      keyPrefix: 'test',
      kind: 'personal',
      principalId,
      createdById: scopePrincipalId,
      scopes,
      createdAt: new Date(),
      lastUsedAt: null,
      expiresAt: null,
      revokedAt: null,
    },
    principalId,
    scopePrincipalId,
    role: 'admin',
    principal: null,
    importMode: false,
    permissions: new Set(permissions),
  }
}
