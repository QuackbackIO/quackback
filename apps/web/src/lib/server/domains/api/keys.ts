import type { z } from 'zod'
import type { RoleId } from '@quackback/ids'
import { hasApiScope } from '@/lib/shared/api-key-scopes'
import { ForbiddenError, ValidationError } from '@/lib/shared/errors'
import { apiKeyAuditView } from '@/lib/server/domains/api-keys/api-key-audit'
import { recordAuditEvent, snapshotAuditActorRole } from '@/lib/server/audit/log'
import {
  listManagedApiKeys,
  listWorkspaceKeyRoleOptions,
} from '@/lib/server/domains/api-keys/api-key-management'
import {
  createApiKey,
  getApiKeyById,
  updateApiKeyName,
  rotateApiKey,
  revokeApiKey,
  setWorkspaceKeyRole,
  type ApiKey,
  type ApiKeyId,
} from '@/lib/server/domains/api-keys/api-key.service'
import type { keyCreate, keyRename, keyRole } from './key-contract'
import { apiKeyAuditActor, type ApiAuthContext } from './auth'
import { teamGrantPermissions } from './team-grants'
import { parseTypeId } from './validation'

const idOf = (id: string) => parseTypeId<ApiKeyId>(id, 'api_key', 'key ID')
const granter = (auth: ApiAuthContext) => ({
  permissions: teamGrantPermissions(auth),
  role: auth.role,
})
const workspace = (auth: ApiAuthContext) => ({ kind: 'workspace' as const, granter: granter(auth) })
const creator = (auth: ApiAuthContext) => {
  if (auth.apiKey.kind !== 'personal' || !auth.scopePrincipalId)
    throw new ForbiddenError('FORBIDDEN', 'A personal key is required')
  return auth.scopePrincipalId
}

// The person may manage a workspace role yet the authorizing key has fewer
// scopes. Creating, changing grants or rotating a secret cannot expand them.
function delegates(auth: ApiAuthContext, scopes: ApiKey['scopes']) {
  return (
    scopes != null && scopes.length > 0 && scopes.every((s) => hasApiScope(auth.apiKey.scopes, s))
  )
}
function assertDelegates(
  auth: ApiAuthContext,
  scopes: ApiKey['scopes'],
  source: 'requested' | 'stored'
) {
  if (!delegates(auth, scopes))
    throw new ForbiddenError(
      'GRANT_CEILING',
      'A delegated scope exceeds this key’s access'
    ).requiring({
      // Only name grants the caller supplied, never another key's stored scopes.
      scope:
        source === 'requested'
          ? scopes?.find((scope) => !hasApiScope(auth.apiKey.scopes, scope))
          : undefined,
    })
}
async function audit(
  auth: ApiAuthContext,
  headers: Headers,
  key: ApiKey,
  event: 'api_key.created' | 'api_key.updated' | 'api_key.rotated' | 'api_key.revoked',
  actor = apiKeyAuditActor(auth)
) {
  const value = apiKeyAuditView(key)
  await recordAuditEvent({
    event,
    actor,
    headers,
    target: { type: 'api_key', id: key.id },
    ...(event === 'api_key.revoked' ? { before: value } : { after: value }),
    metadata: { kind: key.kind },
  })
}
export async function managedKeys(auth: ApiAuthContext) {
  const keys = await listManagedApiKeys(granter(auth))
  return keys.map((key) => ({ ...key, manageable: key.manageable && delegates(auth, key.scopes) }))
}
export const keyRoles = (auth: ApiAuthContext) => listWorkspaceKeyRoleOptions(granter(auth))
export const keyInfo = (id: string) => getApiKeyById(idOf(id))

export async function issue(
  auth: ApiAuthContext,
  input: z.infer<typeof keyCreate>,
  headers: Headers
) {
  assertDelegates(auth, input.scopes, 'requested')
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null
  if (expiresAt && expiresAt.getTime() <= Date.now())
    throw new ValidationError('VALIDATION_ERROR', 'Choose a future expiry date')
  const result = await createApiKey(
    { ...input, roleId: input.roleId as RoleId, expiresAt, kind: 'workspace' },
    creator(auth),
    granter(auth)
  )
  await audit(auth, headers, result.apiKey, 'api_key.created')
  return { ...result.apiKey, secret: result.plainTextKey }
}
export async function rename(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof keyRename>,
  headers: Headers
) {
  const result = await updateApiKeyName(idOf(id), input.name, workspace(auth))
  await audit(auth, headers, result, 'api_key.updated')
  return result
}
export async function rotate(auth: ApiAuthContext, id: string, headers: Headers) {
  // Scope sets are immutable, and the domain rechecks role, kind and expiry
  // under the key's row lock before replacing the old credential.
  const key = await keyInfo(id)
  assertDelegates(auth, key.scopes, 'stored')
  const result = await rotateApiKey(key.id, workspace(auth))
  await audit(auth, headers, result.apiKey, 'api_key.rotated')
  return { ...result.apiKey, secret: result.plainTextKey }
}
export async function changeRole(
  auth: ApiAuthContext,
  id: string,
  input: z.infer<typeof keyRole>,
  headers: Headers
) {
  const key = await keyInfo(id)
  assertDelegates(auth, key.scopes, 'stored')
  const result = await setWorkspaceKeyRole(
    key.id,
    input.roleId as RoleId,
    granter(auth),
    creator(auth)
  )
  await audit(auth, headers, result, 'api_key.updated')
  return result
}
export async function revoke(auth: ApiAuthContext, id: string, headers: Headers) {
  const key = await keyInfo(id)
  const actor =
    key.kind === 'workspace' && key.id === auth.apiKey.id
      ? await snapshotAuditActorRole(apiKeyAuditActor(auth))
      : undefined
  await revokeApiKey(key.id)
  await audit(auth, headers, key, 'api_key.revoked', actor)
  return { id: key.id, revoked: true }
}
