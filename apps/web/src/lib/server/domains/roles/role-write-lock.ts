import type { RoleId } from '@quackback/ids'
import { NotFoundError } from '@/lib/shared/errors'
import { eq, roles, sql, type Database, type Transaction } from '@/lib/server/db'

/**
 * All team role changes, including promotions to Admin, share the last-admin
 * lock. Take any bootstrap or seat ledger lock first, then team roles,
 * pending invitations or workspace keys, the person and finally the role.
 * Revoke personal keys after changing the person's membership.
 * Read custom role limits before the transaction.
 */
export async function lockTeamRoles(
  tx: Transaction | Database,
  selectedRoleId?: RoleId
): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(7061636)`)
  // Deletion takes the same lock. A role selected before the wait might
  // have disappeared. Report that before writing keys, people or invitations.
  if (selectedRoleId) {
    const { loadRole } = await import('./role.service')
    await loadRole(selectedRoleId, tx)
  }
}

/** Serializes concurrent edits of one role (and its permission rows). */
export async function lockRoleRow(tx: Transaction, roleId: RoleId): Promise<void> {
  const [role] = await tx
    .select({ id: roles.id })
    .from(roles)
    .where(eq(roles.id, roleId))
    .limit(1)
    .for('update')
  if (!role) throw new NotFoundError('ROLE_NOT_FOUND', 'Role not found')
}
