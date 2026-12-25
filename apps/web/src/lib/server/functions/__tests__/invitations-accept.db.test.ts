/**
 * Accept-time seat backstop against live roster rows.
 *
 * The mock suite proves the handler calls enforceSeatLimit. This one drives
 * acceptInvitationFn through real principals, a pending team invite, and a
 * projected maxTeamSeats, so a refused accept leaves the invite pending.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createId, type PrincipalId, type RoleId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  eq,
  invitation,
  principal,
  principalRoleAssignments,
  roles,
  settings,
  user,
} from '@/lib/server/db'
import { storedCloud } from '@/lib/server/domains/settings/cloud/__tests__/cloud-fixture'
import * as rolePlan from '@/lib/server/domains/roles/role.plan-lock'
import { TierLimitError } from '@/lib/server/errors/tier-limit-error'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
}))

vi.mock('@tanstack/react-start', () => ({
  createServerFn: () => {
    const chain: Record<string, unknown> = {}
    chain.validator = () => chain
    chain.handler = (handler: (args: { data?: unknown }) => Promise<unknown>) =>
      Object.assign((args?: { data?: unknown }) => handler(args ?? {}), chain)
    return chain
  },
}))

vi.mock('@tanstack/react-start/server', () => ({
  getRequestHeaders: () => new Headers(),
}))

const hoisted = vi.hoisted(() => ({
  getSession: vi.fn(),
}))

vi.mock('@/lib/server/auth/session', () => ({ getSession: hoisted.getSession }))
vi.mock('@/lib/server/cache', () => ({
  cacheDel: vi.fn(),
  CACHE_KEYS: { PRINCIPAL_BY_USER: (id: string) => `principal:user:${id}` },
}))
vi.mock('@/lib/server/storage/s3', () => ({ getPublicUrlOrNull: () => null }))
vi.mock('@/lib/server/auth/magic-link-mint', () => ({
  revokeMagicLinkTokens: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/domains/teams', () => ({
  addPrincipalToDefaultTeam: vi.fn(),
}))
vi.mock('@/lib/server/domains/principals/membership-sync', () => ({
  enqueueMembershipSync: vi.fn(async () => {}),
}))
vi.mock('@/lib/server/domains/settings/cloud/cloud.service', () => ({
  getCloudConfig: async () => ({ enabled: true, plan: 'business', trialActive: false }),
}))

// Which caps the plan enforces now (past the grace). The real answer is proved
// against a database in plan-limits.team.db.test.ts.
const enforced = vi.hoisted(() => ({ keys: new Set<string>() }))
vi.mock('@/lib/server/domains/plan-limits/plan-limits.service', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('@/lib/server/domains/plan-limits/plan-limits.service')
  >()),
  isCapEnforced: async (key: string) => enforced.keys.has(key),
}))

const { acceptInvitationFn } = await import('../invitations')
const { countSeatUsage } = await import('@/lib/server/domains/principals/seat-usage')
const { invalidateTierLimitsCache } =
  await import('@/lib/server/domains/settings/tier-limits.service')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: user.id, email: user.email }).from(user).limit(0)
    await db
      .select({ id: principal.id, role: principal.role, type: principal.type })
      .from(principal)
      .limit(0)
    await db.select({ id: invitation.id, kind: invitation.kind }).from(invitation).limit(0)
    await db.select({ id: settings.id, cloud: settings.cloud }).from(settings).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

async function seedUser(email: string, emailVerified = true): Promise<UserId> {
  const userId = createId('user') as UserId
  await testDb.insert(user).values({ id: userId, name: 'Teammate', email, emailVerified })
  return userId
}

async function seedMember(email: string): Promise<UserId> {
  const userId = await seedUser(email)
  await testDb.insert(principal).values({
    id: createId('principal') as PrincipalId,
    userId,
    role: 'member',
    type: 'user',
    createdAt: new Date(),
  })
  return userId
}

async function projectMaxTeamSeats(maxTeamSeats: number): Promise<void> {
  const cloud = storedCloud('business')
  const projection = {
    ...cloud,
    projection: {
      ...cloud.projection,
      subscriptionStatus: 'active' as const,
      canManageBilling: true,
      planLimits: { ...cloud.projection.planLimits, maxTeamSeats },
      freeLimits: { ...cloud.projection.freeLimits, maxTeamSeats: 1 },
    },
  }
  const existing = await testDb.select({ id: settings.id }).from(settings)
  if (existing.length === 0) {
    await testDb.insert(settings).values({
      id: createId('workspace'),
      name: 'Acme',
      slug: `acme-${suffix()}`,
      createdAt: new Date(),
      cloud: projection,
    })
  } else {
    await testDb.update(settings).set({ cloud: projection }).where(eq(settings.id, existing[0].id))
  }
  invalidateTierLimitsCache()
}

afterAll(() => fixture.close())

describe.skipIf(!fixture.available)('acceptInvitationFn seat backstop', () => {
  beforeEach(async () => {
    await fixture.begin()
    hoisted.getSession.mockReset()
    invalidateTierLimitsCache()
  })
  afterEach(() => {
    enforced.keys.clear()
    return fixture.rollback()
  })

  async function acceptCustomRoleInvite(): Promise<{ inviteeId: UserId; roleId: RoleId }> {
    const before = await countSeatUsage()
    const inviterId = await seedMember(`inviter-${suffix()}@acme.test`)
    await projectMaxTeamSeats(before.members + 5)
    const roleId = createId('role') as RoleId
    await testDb
      .insert(roles)
      .values({ id: roleId, key: roleId, name: 'Acme Support', isSystem: false })
    const email = `invitee-${suffix()}@acme.test`
    const inviteeId = await seedUser(email)
    const invitationId = createId('invite')
    await testDb.insert(invitation).values({
      id: invitationId,
      email,
      status: 'pending',
      kind: 'team',
      role: 'member',
      roleId,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
      inviterId,
    })
    hoisted.getSession.mockResolvedValue({
      session: { id: 'sess_1' },
      user: {
        id: inviteeId,
        email,
        name: 'Invitee',
        emailVerified: true,
        createdAt: new Date().toISOString(),
      },
    })
    await acceptInvitationFn({ data: { invitationId } })
    return { inviteeId, roleId }
  }

  async function assignedRoles(userId: UserId): Promise<string[]> {
    const p = await testDb.query.principal.findFirst({ where: eq(principal.userId, userId) })
    expect(p?.role).toBe('member')
    const rows = await testDb
      .select({ roleId: principalRoleAssignments.roleId })
      .from(principalRoleAssignments)
      .where(eq(principalRoleAssignments.principalId, p!.id))
    return rows.map((r) => r.roleId)
  }

  it('lands an old custom-role invite as the plain member once the plan holds custom roles', async () => {
    enforced.keys.add('maxCustomRoles')
    const { inviteeId, roleId } = await acceptCustomRoleInvite()
    expect(await assignedRoles(inviteeId)).not.toContain(roleId)
  })

  it('gives the custom role while the plan does not hold custom roles', async () => {
    const { inviteeId, roleId } = await acceptCustomRoleInvite()
    expect(await assignedRoles(inviteeId)).toContain(roleId)
  })

  it('refuses accept when members already fill the seat cap and leaves the invite pending', async () => {
    const before = await countSeatUsage()
    const inviterId = await seedMember(`inviter-${suffix()}@acme.test`)
    await projectMaxTeamSeats(before.members + 1)

    const email = `invitee-${suffix()}@acme.test`
    const inviteeId = await seedUser(email)
    const invitationId = createId('invite')
    await testDb.insert(invitation).values({
      id: invitationId,
      email,
      status: 'pending',
      kind: 'team',
      role: 'member',
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
      inviterId,
    })

    hoisted.getSession.mockResolvedValue({
      session: { id: 'sess_1' },
      user: {
        id: inviteeId,
        email,
        name: 'Invitee',
        emailVerified: true,
        createdAt: new Date().toISOString(),
      },
    })

    await expect(acceptInvitationFn({ data: { invitationId } })).rejects.toBeInstanceOf(
      TierLimitError
    )

    const [row] = await testDb
      .select({ status: invitation.status })
      .from(invitation)
      .where(eq(invitation.id, invitationId))
    expect(row?.status).toBe('pending')

    const seated = await testDb.query.principal.findFirst({
      where: eq(principal.userId, inviteeId),
    })
    expect(seated).toBeUndefined()
  })
})

describe.skipIf(!fixture.available)('acceptInvitationFn verified email', () => {
  beforeEach(async () => {
    await fixture.begin()
    hoisted.getSession.mockReset()
    invalidateTierLimitsCache()
  })
  afterEach(() => fixture.rollback())

  /** A portal user with a pending team invite for their address, signed in. */
  async function invitedPortalUser(emailVerified: boolean) {
    const before = await countSeatUsage()
    const inviterId = await seedMember(`inviter-${suffix()}@acme.test`)
    await projectMaxTeamSeats(before.members + 5)
    const email = `invitee-${suffix()}@acme.test`
    const inviteeId = await seedUser(email, emailVerified)
    const principalId = createId('principal') as PrincipalId
    await testDb.insert(principal).values({
      id: principalId,
      userId: inviteeId,
      role: 'user',
      type: 'user',
      createdAt: new Date(),
    })
    const invitationId = createId('invite')
    await testDb.insert(invitation).values({
      id: invitationId,
      email,
      status: 'pending',
      kind: 'team',
      role: 'admin',
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(),
      inviterId,
    })
    hoisted.getSession.mockResolvedValue({
      session: { id: 'sess_1' },
      user: {
        id: inviteeId,
        email,
        name: 'Invitee',
        emailVerified,
        createdAt: new Date().toISOString(),
      },
    })
    return { invitationId, principalId }
  }

  async function standing(ids: { invitationId: string; principalId: PrincipalId }) {
    const [invite] = await testDb
      .select({ status: invitation.status })
      .from(invitation)
      .where(eq(invitation.id, ids.invitationId as never))
    const [person] = await testDb
      .select({ role: principal.role })
      .from(principal)
      .where(eq(principal.id, ids.principalId))
    return { invite: invite?.status, role: person?.role }
  }

  it('refuses a matching but unverified session: the invite stays pending and no role is written', async () => {
    const ids = await invitedPortalUser(false)

    const result = await acceptInvitationFn({ data: { invitationId: ids.invitationId } })

    expect(result).toMatchObject({ ok: false, code: 'EMAIL_NOT_VERIFIED' })
    expect(await standing(ids)).toEqual({ invite: 'pending', role: 'user' })
  })

  it.each([0, 1])('recounts seats after removal with %i free', async (free) => {
    const ids = await invitedPortalUser(true)
    const roleId = createId('role') as RoleId
    await testDb.insert(roles).values({ id: roleId, key: roleId, name: 'Triage', isSystem: false })
    await testDb
      .update(invitation)
      .set({ role: 'member', roleId })
      .where(eq(invitation.id, ids.invitationId))
    await projectMaxTeamSeats((await countSeatUsage()).members + free)
    await testDb.update(principal).set({ role: 'member' }).where(eq(principal.id, ids.principalId))

    // Removal wins while the plan is being checked, before the claim starts.
    const check = vi.spyOn(rolePlan, 'isCustomRoleHeld').mockImplementationOnce(async () => {
      await testDb.update(principal).set({ role: 'user' }).where(eq(principal.id, ids.principalId))
      return false
    })
    try {
      const claim = acceptInvitationFn({ data: { invitationId: ids.invitationId } })
      if (free) {
        await expect(claim).resolves.toMatchObject({ ok: true })
        expect(await standing(ids)).toEqual({ invite: 'accepted', role: 'member' })
      } else {
        await expect(claim).rejects.toMatchObject({ statusCode: 402, limit: 'maxTeamSeats' })
        expect(await standing(ids)).toEqual({ invite: 'pending', role: 'user' })
      }
      expect(check).toHaveBeenCalledOnce()
    } finally {
      check.mockRestore()
    }
  })

  it('accepts a verified session with the same rows', async () => {
    const ids = await invitedPortalUser(true)

    const result = await acceptInvitationFn({ data: { invitationId: ids.invitationId } })

    expect(result).toMatchObject({ ok: true })
    expect(await standing(ids)).toEqual({ invite: 'accepted', role: 'admin' })
  })
})
