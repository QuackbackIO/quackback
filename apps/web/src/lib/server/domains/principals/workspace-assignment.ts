import type { PrincipalId, RoleId } from '@quackback/ids'
import { and, eq, isNull, principalRoleAssignments, roles } from '@/lib/server/db'
import { NotFoundError } from '@/lib/shared/errors'
import { presetForLegacyRole } from '@/lib/shared/permissions'
import { isTeamMember, type Role } from '@/lib/shared/roles'
import type { Executor, SetRoleOpts } from './principal.factory'

/** Recheck the target after taking the team lock and locking the person. */
export async function assertMemberEdit(
  exec: Executor,
  target: { id: PrincipalId; role: string; type: string } | undefined,
  edit: NonNullable<SetRoleOpts['memberEdit']>,
  assignRoleId?: RoleId
): Promise<void> {
  if (!target || target.type !== 'user' || !isTeamMember(target.role)) {
    throw new NotFoundError('MEMBER_NOT_FOUND', 'Team member not found')
  }
  const { assertCanChangeTeamRole } = await import('@/lib/server/domains/roles/role.grants')
  assertCanChangeTeamRole(target.role, edit.granterRole)
  if (assignRoleId) {
    // Role deletion takes the same lock. Check that the selected role
    // survived the wait before replacing any assignments.
    const { loadRole } = await import('@/lib/server/domains/roles/role.service')
    await loadRole(assignRoleId, exec)
    if (edit.lockedRoleError) {
      const [held] = await exec
        .select({ id: principalRoleAssignments.id })
        .from(principalRoleAssignments)
        .where(
          and(
            eq(principalRoleAssignments.principalId, target.id),
            eq(principalRoleAssignments.roleId, assignRoleId),
            isNull(principalRoleAssignments.teamId)
          )
        )
        .limit(1)
        .for('update')
      if (!held) throw edit.lockedRoleError
    }
  }
}

/**
 * Mirror the legacy role column into principal_role_assignments (workspace-wide
 * rows only; team-scoped grants are never touched). The assignment is what
 * permissionsForPrincipal reads first, so a role write that skipped this would
 * leave the old grant live: a demoted or removed teammate keeping Owner
 * permissions through every requireAuth gate.
 */
export async function reconcileWorkspaceAssignment(
  exec: Executor,
  principalId: PrincipalId,
  role: Role,
  assignRoleId?: RoleId,
  assignGrantedBy?: PrincipalId
): Promise<void> {
  await exec
    .delete(principalRoleAssignments)
    .where(
      and(
        eq(principalRoleAssignments.principalId, principalId),
        isNull(principalRoleAssignments.teamId)
      )
    )

  let roleId: RoleId | null = assignRoleId ?? null
  if (!roleId) {
    const presetKey = presetForLegacyRole(role)
    if (!presetKey) return
    const [preset] = await exec
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, presetKey))
      .limit(1)
    // No seeded preset row (pre-seed environment): leave zero assignments and
    // let resolution fall back to the legacy preset expansion.
    if (!preset) return
    roleId = preset.id
  }
  await exec
    .insert(principalRoleAssignments)
    .values({
      principalId,
      roleId,
      // Only explicit grants record a grantor; preset reconciles stay NULL so
      // the seed heal keeps owning them.
      grantedByPrincipalId: assignRoleId != null ? (assignGrantedBy ?? null) : null,
    })
    .onConflictDoNothing()
}
