/**
 * Real-Postgres coverage for the custom-role assignment surface on
 * updateMemberRole (principal.service.ts): a custom grant rides the member
 * legacy role plus a workspace assignment, the Owner preset is unreachable
 * through it, and the last-admin rail composes unchanged.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId, type PrincipalId, type RoleId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  and,
  eq,
  isNull,
  principal,
  principalRoleAssignments,
  roles,
  session,
  settings,
  teams,
  user,
} from '@/lib/server/db'
import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  SYSTEM_ROLES,
  presetForLegacyRole,
} from '@/lib/shared/permissions'
import { ForbiddenError, ValidationError } from '@/lib/shared/errors'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).guardedTestDb,
}))

vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { PRINCIPAL_BY_USER: (id: string) => `principal:user:${id}` },
}))

vi.mock('@/lib/server/domains/teams', () => ({
  addPrincipalToDefaultTeam: vi.fn(),
}))

vi.mock('@/lib/server/domains/principals/membership-sync', () => ({
  enqueueMembershipSync: vi.fn(async () => {}),
}))

import * as factory from '../principal.factory'
import * as planLimits from '@/lib/server/domains/plan-limits/plan-limits.service'
import { removeTeamMember, updateMemberRole } from '../principal.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: roles.id }).from(roles).limit(0)
    await db.select({ id: principal.id }).from(principal).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

async function seedTeammate(role: 'admin' | 'member' | 'user') {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb.insert(user).values({ id: userId, name: 'T', email: `t-${suffix()}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role, type: 'user', createdAt: new Date() })
  return { userId, principalId }
}

async function insertCustomRole(): Promise<RoleId> {
  const id = createId('role') as RoleId
  await testDb.insert(roles).values({ id, key: id, name: 'Custom', isSystem: false })
  return id
}

async function workspaceAssignmentKeys(principalId: PrincipalId) {
  const rows = await testDb
    .select({ roleId: principalRoleAssignments.roleId })
    .from(principalRoleAssignments)
    .where(
      and(
        eq(principalRoleAssignments.principalId, principalId),
        isNull(principalRoleAssignments.teamId)
      )
    )
  return rows.map((r) => r.roleId)
}

if (fixture.available) {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())
}

describe.skipIf(!fixture.available)('updateMemberRole — custom grants (real Postgres)', () => {
  describe('a competing membership change before the role save acquires its lock', () => {
    // Advance the other write after the service has read the member but
    // before this save enters its transaction. Both use real Postgres rows.
    function beforeSave(change: () => Promise<void>) {
      const write = factory.setPrincipalRole
      vi.spyOn(factory, 'setPrincipalRole').mockImplementationOnce(async (...args) => {
        await change()
        return write(...args)
      })
    }

    afterEach(() => vi.restoreAllMocks())

    it.each(['member', 'admin'] as const)(
      'does not return a removed person as %s',
      async (role) => {
        const acting = await seedTeammate('admin')
        const { principalId } = await seedTeammate('member')
        beforeSave(async () => {
          await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, principalId))
        })
        await expect(
          updateMemberRole(principalId, role, acting.principalId, null, undefined, {
            granterPermissions: ALL_PERMISSIONS,
            granterRole: 'admin',
          })
        ).rejects.toMatchObject({ code: 'MEMBER_NOT_FOUND' })
        const [row] = await testDb.select().from(principal).where(eq(principal.id, principalId))
        expect(row.role).toBe('user')
        expect(await workspaceAssignmentKeys(principalId)).toEqual([])
      }
    )

    it('does not let a portal user join the team on a locked custom role', async () => {
      const acting = await seedTeammate('admin')
      const { principalId, userId } = await seedTeammate('user')
      // A successful promotion locks the workspace seat ledger.
      if (!(await testDb.query.settings.findFirst({ columns: { id: true } }))) {
        await testDb.insert(settings).values({
          id: createId('workspace'),
          name: 'Test',
          slug: 'test',
          createdAt: new Date(),
        })
      }
      const locked = await insertCustomRole()
      await testDb.update(user).set({ emailVerified: true }).where(eq(user.id, userId))
      await testDb.insert(session).values({
        id: `sess-${suffix()}`,
        token: `tok-${suffix()}`,
        userId,
        scope: 'portal',
        expiresAt: new Date(Date.now() + 86_400_000),
        updatedAt: new Date(),
      })
      const limit = vi.spyOn(planLimits, 'isCapEnforced').mockResolvedValue(true)
      const promote = () =>
        updateMemberRole(principalId, 'member', acting.principalId, null, undefined, {
          assignRoleId: locked,
          granterPermissions: ALL_PERMISSIONS,
          granterRole: 'admin',
        })
      await expect(promote()).rejects.toMatchObject({
        code: 'CUSTOM_ROLES_LOCKED',
        statusCode: 402,
      })
      const [row] = await testDb.select().from(principal).where(eq(principal.id, principalId))
      expect(row.role).toBe('user')
      expect(await workspaceAssignmentKeys(principalId)).toEqual([])

      // The same signed-in person qualifies once the plan permits the role.
      limit.mockResolvedValue(false)
      await promote()
      expect(await workspaceAssignmentKeys(principalId)).toEqual([locked])
    })

    it('does not turn a team-only grant into a locked workspace role', async () => {
      const acting = await seedTeammate('admin')
      const { principalId } = await seedTeammate('member')
      const locked = await insertCustomRole()
      const teamId = createId('team')
      await testDb.insert(teams).values({ id: teamId, name: 'Support' })
      await testDb.insert(principalRoleAssignments).values({ principalId, roleId: locked, teamId })
      vi.spyOn(planLimits, 'isCapEnforced').mockResolvedValue(true)
      await expect(
        updateMemberRole(principalId, 'member', acting.principalId, null, undefined, {
          assignRoleId: locked,
          granterPermissions: ALL_PERMISSIONS,
        })
      ).rejects.toMatchObject({ code: 'CUSTOM_ROLES_LOCKED', statusCode: 402 })
      const grants = await testDb
        .select({
          roleId: principalRoleAssignments.roleId,
          teamId: principalRoleAssignments.teamId,
        })
        .from(principalRoleAssignments)
        .where(eq(principalRoleAssignments.principalId, principalId))
      expect(grants).toEqual([{ roleId: locked, teamId }])
    })

    it('does not restore a locked role replaced with Contributor', async () => {
      const acting = await seedTeammate('admin')
      const { principalId } = await seedTeammate('member')
      const locked = await insertCustomRole()
      const [preset] = await testDb
        .select()
        .from(roles)
        .where(eq(roles.key, SYSTEM_ROLES.CONTRIBUTOR))
      await testDb.insert(principalRoleAssignments).values({ principalId, roleId: locked })
      vi.spyOn(planLimits, 'isCapEnforced').mockResolvedValue(true)
      beforeSave(async () => {
        await testDb
          .update(principalRoleAssignments)
          .set({ roleId: preset.id })
          .where(eq(principalRoleAssignments.principalId, principalId))
      })
      await expect(
        updateMemberRole(principalId, 'member', acting.principalId, null, undefined, {
          assignRoleId: locked,
          granterPermissions: ALL_PERMISSIONS,
        })
      ).rejects.toMatchObject({ code: 'CUSTOM_ROLES_LOCKED', statusCode: 402 })
      expect(await workspaceAssignmentKeys(principalId)).toEqual([preset.id])
    })

    it.each(['save', 'remove'])(
      'refuses a %s after the teammate becomes an admin',
      async (action) => {
        const acting = await seedTeammate('member')
        await seedTeammate('admin')
        const { principalId } = await seedTeammate('member')
        beforeSave(async () => {
          await testDb.update(principal).set({ role: 'admin' }).where(eq(principal.id, principalId))
        })
        const opts = { granterRole: 'member' as const, granterPermissions: ALL_PERMISSIONS }
        await expect(
          action === 'save'
            ? updateMemberRole(principalId, 'member', acting.principalId, null, undefined, opts)
            : removeTeamMember(principalId, acting.principalId, null, undefined, opts)
        ).rejects.toMatchObject({ code: 'GRANT_CEILING' })
        expect(
          (await testDb.query.principal.findFirst({ where: eq(principal.id, principalId) }))?.role
        ).toBe('admin')
      }
    )

    it('refuses a role deleted after it was selected', async () => {
      const acting = await seedTeammate('admin')
      const { principalId } = await seedTeammate('member')
      const roleId = await insertCustomRole()
      beforeSave(async () => {
        await testDb.delete(roles).where(eq(roles.id, roleId))
      })
      await expect(
        updateMemberRole(principalId, 'member', acting.principalId, null, undefined, {
          assignRoleId: roleId,
          granterPermissions: ALL_PERMISSIONS,
        })
      ).rejects.toMatchObject({ code: 'ROLE_NOT_FOUND' })
      expect(await workspaceAssignmentKeys(principalId)).toEqual([])
    })
  })

  it('grants a custom role: legacy column stays member, assignment carries it', async () => {
    const acting = await seedTeammate('admin')
    const target = await seedTeammate('member')
    const customRoleId = await insertCustomRole()

    await updateMemberRole(target.principalId, 'member', acting.principalId, null, undefined, {
      assignRoleId: customRoleId,
      granterPermissions: ALL_PERMISSIONS,
    })

    const [row] = await testDb.select().from(principal).where(eq(principal.id, target.principalId))
    expect(row.role).toBe('member')
    expect(await workspaceAssignmentKeys(target.principalId)).toEqual([customRoleId])
  })

  it('rejects a custom grant on the admin legacy role', async () => {
    const acting = await seedTeammate('admin')
    const target = await seedTeammate('member')
    const customRoleId = await insertCustomRole()

    await expect(
      updateMemberRole(target.principalId, 'admin', acting.principalId, null, undefined, {
        assignRoleId: customRoleId,
        granterPermissions: ALL_PERMISSIONS,
      })
    ).rejects.toThrow(ValidationError)
  })

  it('never grants the Owner preset through assignRoleId', async () => {
    const acting = await seedTeammate('admin')
    const target = await seedTeammate('member')
    const [owner] = await testDb
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, SYSTEM_ROLES.OWNER))
      .limit(1)

    await expect(
      updateMemberRole(target.principalId, 'member', acting.principalId, null, undefined, {
        assignRoleId: owner.id,
        granterPermissions: ALL_PERMISSIONS,
      })
    ).rejects.toThrow(ForbiddenError)
  })

  it('assignment is a grant: rejects a role richer than the assigner (ceiling)', async () => {
    const acting = await seedTeammate('admin')
    const target = await seedTeammate('member')
    // A rich role carrying billing.manage; the assigner holds member.manage
    // but not billing — the F1 escalation shape.
    const richRoleId = await insertCustomRole()
    const [billing] = await testDb
      .select({ id: (await import('@/lib/server/db')).permissions.id })
      .from((await import('@/lib/server/db')).permissions)
      .where(eq((await import('@/lib/server/db')).permissions.key, PERMISSIONS.BILLING_MANAGE))
      .limit(1)
    await testDb
      .insert((await import('@/lib/server/db')).rolePermissions)
      .values({ roleId: richRoleId, permissionId: billing.id })

    await expect(
      updateMemberRole(target.principalId, 'member', acting.principalId, null, undefined, {
        assignRoleId: richRoleId,
        granterPermissions: [PERMISSIONS.MEMBER_MANAGE, PERMISSIONS.MEMBER_VIEW],
      })
    ).rejects.toThrow(/permissions you don't hold/)
    expect(await workspaceAssignmentKeys(target.principalId)).toEqual([])
  })

  it('fails closed when the assigner set is missing entirely', async () => {
    const acting = await seedTeammate('admin')
    const target = await seedTeammate('member')
    const customRoleId = await insertCustomRole()

    await expect(
      updateMemberRole(target.principalId, 'member', acting.principalId, null, undefined, {
        assignRoleId: customRoleId,
      })
    ).rejects.toThrow(ForbiddenError)
  })

  it('demote-to-custom (two admins) replaces the Owner row and records the grantor', async () => {
    const acting = await seedTeammate('admin')
    const target = await seedTeammate('admin')
    const [owner] = await testDb
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, SYSTEM_ROLES.OWNER))
      .limit(1)
    await testDb
      .insert(principalRoleAssignments)
      .values({ principalId: target.principalId, roleId: owner.id })
    const customRoleId = await insertCustomRole()

    await updateMemberRole(target.principalId, 'member', acting.principalId, null, undefined, {
      assignRoleId: customRoleId,
      granterPermissions: ALL_PERMISSIONS,
      granterRole: 'admin',
    })

    const rows = await testDb
      .select()
      .from(principalRoleAssignments)
      .where(
        and(
          eq(principalRoleAssignments.principalId, target.principalId),
          isNull(principalRoleAssignments.teamId)
        )
      )
    expect(rows.map((r) => r.roleId)).toEqual([customRoleId])
    expect(rows[0].grantedByPrincipalId).toBe(acting.principalId)
  })

  it('choosing Member with no roleId moves a custom-role holder to the member preset', async () => {
    const acting = await seedTeammate('admin')
    const target = await seedTeammate('member')
    const customRoleId = await insertCustomRole()
    await updateMemberRole(target.principalId, 'member', acting.principalId, null, undefined, {
      assignRoleId: customRoleId,
      granterPermissions: ALL_PERMISSIONS,
    })

    await updateMemberRole(target.principalId, 'member', acting.principalId, null, undefined, {
      granterPermissions: ALL_PERMISSIONS,
      granterRole: 'admin',
    })

    const [preset] = await testDb
      .select({ id: roles.id })
      .from(roles)
      .where(eq(roles.key, presetForLegacyRole('member')!))
      .limit(1)
    expect(await workspaceAssignmentKeys(target.principalId)).toEqual([preset.id])
  })

  it('the last-admin rail fires on a demote-to-custom', async () => {
    const acting = await seedTeammate('member')
    const lastAdmin = await seedTeammate('admin')
    const customRoleId = await insertCustomRole()

    await expect(
      updateMemberRole(lastAdmin.principalId, 'member', acting.principalId, null, undefined, {
        assignRoleId: customRoleId,
        granterPermissions: ALL_PERMISSIONS,
        granterRole: 'admin',
      })
    ).rejects.toThrow(/last admin/i)
  })
})
