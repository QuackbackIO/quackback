import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'
import { ForbiddenError } from '@/lib/shared/errors'

// A single installation receives status changes for linked items, including
// private posts and other teammates' tickets, even after its installer leaves.
export const syncPermissions = [
  PERMISSIONS.STATUS_VIEW,
  PERMISSIONS.POST_VIEW_PRIVATE,
  PERMISSIONS.POST_SET_STATUS,
  PERMISSIONS.TICKET_VIEW,
  PERMISSIONS.TICKET_VIEW_ALL,
  PERMISSIONS.TICKET_SET_STATUS,
] as const

function missingStatusPermission(held: Iterable<PermissionKey>) {
  const permissions = new Set(held)
  return syncPermissions.find((permission) => !permissions.has(permission))
}

export function hasStatusAuthority(held: Iterable<PermissionKey>) {
  return !missingStatusPermission(held)
}

export function assertStatusAuthority(held: Iterable<PermissionKey>) {
  const permission = missingStatusPermission(held)
  if (permission)
    throw new ForbiddenError(
      'FORBIDDEN',
      'Status sync requires permission to view and set statuses on private posts and all tickets.'
    ).requiring({ permission })
}

/** Reconnects, reactivation and destination changes can re-enable stored rules
 * without directly calling the status sync endpoint. */
export function assertMayResumeSync(
  config: Record<string, unknown> | undefined,
  held: Iterable<PermissionKey>
) {
  const permissions = new Set(held)
  const label = config?.labelToPost
  if (
    label &&
    typeof label === 'object' &&
    'enabled' in label &&
    label.enabled === true &&
    !permissions.has(PERMISSIONS.POST_CREATE)
  )
    throw new ForbiddenError(
      'FORBIDDEN',
      'Label-based post creation requires permission to create posts.'
    ).requiring({ permission: PERMISSIONS.POST_CREATE })
  if (
    config &&
    (config.statusSyncEnabled === true ||
      ['pushStatusMappings', 'ticketPushStatusMappings'].some(
        (k) => config[k] && typeof config[k] === 'object' && Object.keys(config[k]).length > 0
      ))
  )
    assertStatusAuthority(permissions)
}
