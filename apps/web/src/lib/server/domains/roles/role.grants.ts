/**
 * The assignment-grant ceiling, shared by every surface that writes a role
 * assignment (updateMemberRole, the invite send path, and through them the
 * REST PATCH). Kept beside the role service but in its own module so the
 * service stays within size bounds.
 */
import { db, type Database, type Transaction } from '@/lib/server/db'
import type { RoleId } from '@quackback/ids'
import { SYSTEM_ROLES, SYSTEM_ROLE_PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'
import { isAdmin, type Role } from '@/lib/shared/roles'
import { assertWithinCeiling } from './role.ceiling'
import { loadRole, permissionKeysForRole } from './role.service'

/**
 * Validate that `roleId` may be granted by an assigner holding `granter`:
 * the role exists, is not the Owner preset (that tier rides the legacy
 * 'admin' role and its promotion path), and its bundle is within the
 * assigner's own permission set. Assignment IS a grant — the same ceiling as
 * authoring applies, or member.manage becomes a path to hand out bundles the
 * assigner doesn't hold.
 */
export async function assertGrantableRole(
  roleId: RoleId,
  granter: readonly PermissionKey[],
  exec: Database | Transaction = db
): Promise<{ id: RoleId; key: string; name: string; isSystem: boolean }> {
  const role = await loadRole(roleId, exec)
  if (role.key === SYSTEM_ROLES.OWNER) {
    throw new ForbiddenError('FORBIDDEN', 'Grant Owner by promoting to admin instead')
  }
  const targetKeys = await permissionKeysForRole(exec, role.id)
  assertWithinCeiling(
    [...targetKeys],
    new Set(granter),
    "You can't grant a role with permissions you don't hold"
  )
  return { id: role.id, key: role.key, name: role.name, isSystem: role.isSystem }
}

/**
 * The legacy-tier half of the grant ceiling: the Admin role (the Owner tier,
 * every permission) is granted only by an admin. member.manage alone adds and
 * re-roles people as members; without this cap it would hand out a tier above
 * the granter's own. Applies to promotion, role change and invites alike, and
 * fails closed when the granter's role is unknown.
 */
export function assertCanGrantTeamRole(
  role: 'admin' | 'member',
  granterRole: Role | null | undefined
): void {
  if (role === 'admin' && !isAdmin(granterRole)) {
    throw new ForbiddenError('GRANT_CEILING', 'Only an admin can grant the Admin role')
  }
}

/** The plain tiers grant a complete preset. Check its entire bundle just
 * like an explicit role. A custom role rides the member tier but has already
 * been checked against its own bundle and must not gain the Manager preset. */
export function assertPresetGrant(
  role: 'admin' | 'member',
  granter: readonly PermissionKey[] | undefined
) {
  const preset = role === 'admin' ? SYSTEM_ROLES.OWNER : SYSTEM_ROLES.MANAGER
  assertWithinCeiling(
    SYSTEM_ROLE_PERMISSIONS[preset],
    new Set(granter),
    "You can't grant a preset with permissions you don't hold"
  )
}

/**
 * The ceiling on changing someone who already holds Admin: demoting an admin
 * or removing them from the team is reserved to admins, so member.manage
 * cannot strip an admin of the tier it may not grant. Fails closed when the
 * granter's role is unknown. The last-admin guard still applies on top.
 */
export function assertCanChangeTeamRole(
  targetRole: string,
  granterRole: Role | null | undefined
): void {
  if (isAdmin(targetRole) && !isAdmin(granterRole)) {
    throw new ForbiddenError('GRANT_CEILING', 'Only an admin can change or remove an admin')
  }
}
