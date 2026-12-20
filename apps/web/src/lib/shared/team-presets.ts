import { PERMISSIONS, SYSTEM_ROLE_PERMISSIONS, type PermissionKey } from './permissions'

/** Plain Member grants Manager. Plain Admin grants Owner. The server checks
 * the same bundles again for both direct changes and invitations. */
export function canGrantPreset(
  role: 'admin' | 'member',
  permissions: ReadonlySet<PermissionKey>,
  admin: boolean
): boolean {
  if (!permissions.has(PERMISSIONS.MEMBER_MANAGE) || (role === 'admin' && !admin)) return false
  const keys = role === 'admin' ? SYSTEM_ROLE_PERMISSIONS.owner : SYSTEM_ROLE_PERMISSIONS.manager
  return keys.every((key) => permissions.has(key))
}
