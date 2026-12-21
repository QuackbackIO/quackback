import { PERMISSIONS, type PermissionKey } from '@/lib/shared/permissions'

/** The commercial flags, as the billing projection carries them. */
export interface CommercialActions {
  enabled: boolean
  /** Free, trial or grant: a plan can be bought. */
  canUpgrade: boolean
  /** A billing account exists: a live plan can be changed, or the portal opened. */
  canManageBilling: boolean
}

/**
 * Whether this person can change the workspace's plan from here: the
 * rule an upgrade, subscribe or switch offer uses. It is the rule the
 * billing session route enforces, so an offer is never one the server
 * refuses, and either flag is enough: an ended card-free trial has no billing
 * account yet (canManageBilling false) and a paid workspace cannot "upgrade"
 * (canUpgrade false), but both can choose a plan.
 */
export function canChangePlan(
  billing: CommercialActions,
  permissions: readonly PermissionKey[] | ReadonlySet<PermissionKey>
): boolean {
  const holds =
    permissions instanceof Set
      ? permissions.has(PERMISSIONS.BILLING_MANAGE)
      : (permissions as readonly PermissionKey[]).includes(PERMISSIONS.BILLING_MANAGE)
  return holds && billing.enabled && (billing.canUpgrade || billing.canManageBilling)
}
