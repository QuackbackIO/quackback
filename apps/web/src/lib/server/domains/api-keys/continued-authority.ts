/**
 * Some workspace changes finish asynchronously in an OAuth callback. Persist
 * only a reference to the initiating authority. Key rotation, revocation,
 * expiration, a change of owner and removal from the team must all win.
 */
import type { PrincipalId, ApiKeyId } from '@quackback/ids'
import { db, apiKeys, principal, eq } from '@/lib/server/db'
import { ForbiddenError } from '@/lib/shared/errors'
import {
  hasApiScope,
  parseApiKeyScopes,
  permissionsWithinScopes,
  type ApiKeyScope,
} from '@/lib/shared/api-key-scopes'
import type { PermissionKey } from '@/lib/shared/permissions'
import type { Role } from '@/lib/shared/roles'
import { permissionsForPrincipal } from '@/lib/server/policy/permissions'
import { isPausedTeamSeat } from '../plan-limits/plan-limits.seats'
import { resolveApiKeyAuthority, isActiveTeammate } from './api-key-authority'
import type { ApiKey } from './api-key.types'

export type Initiator = { principalId: PrincipalId; key?: { id: ApiKeyId; prefix: string } }

export function keyInitiator(key: ApiKey): Initiator {
  if (key.kind !== 'personal' || !key.createdById)
    throw new ForbiddenError('FORBIDDEN', 'A personal key is required.')
  return { principalId: key.createdById, key: { id: key.id, prefix: key.keyPrefix } }
}

export async function continuedPermissions(
  who: Initiator,
  required: readonly ApiKeyScope[]
): Promise<ReadonlySet<PermissionKey> | null> {
  if (who.key) {
    const row = await db.query.apiKeys.findFirst({ where: eq(apiKeys.id, who.key.id) })
    if (
      !row ||
      row.kind !== 'personal' ||
      row.keyPrefix !== who.key.prefix ||
      row.createdById !== who.principalId ||
      row.revokedAt ||
      (row.expiresAt && row.expiresAt.getTime() <= Date.now())
    )
      return null
    const scopes = parseApiKeyScopes(row.scopes)
    if (!scopes || !required.every((scope) => hasApiScope(scopes, scope))) return null
    const authority = await resolveApiKeyAuthority(row)
    return authority ? permissionsWithinScopes(authority.permissions, new Set(scopes)) : null
  }
  const person = await db.query.principal.findFirst({
    where: eq(principal.id, who.principalId),
    with: { user: true },
  })
  if (!isActiveTeammate(person) || (await isPausedTeamSeat(person))) return null
  return permissionsForPrincipal(person.id, person.role as Role)
}
