/**
 * Real-Postgres proof that an audit row names the role its actor held: a
 * workspace key's own role (a system role or a custom one) and a teammate's
 * assigned role, by name, as they were when the event happened. The tier in
 * `actor_role` alone reads "member" for all of them. Rows written before the
 * name was recorded keep only the tier.
 *
 * Keys come from createApiKey and authenticate through withApiKeyAuth; the
 * write is recorded by the REST boundary (recordApiWrite), or by the domain
 * the request reached, and read back through queryAuditEvents, the admin
 * feed's query.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { createId, type PrincipalId, type RoleId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import {
  apiKeys,
  auditLog,
  eq,
  permissions,
  principal,
  principalRoleAssignments,
  rolePermissions,
  roles,
  settings,
  user,
} from '@/lib/server/db'
import { sql } from 'drizzle-orm'
import { API_KEY_SCOPES } from '@/lib/shared/api-key-scopes'
import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  SYSTEM_ROLES,
  type PermissionKey,
} from '@/lib/shared/permissions'
import type { AuthContext } from '@/lib/server/functions/auth-helpers'

vi.mock('@/lib/server/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/db')>()),
  db: (await import('@/lib/server/__tests__/db-test-fixture')).testDb,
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

vi.mock('@/lib/server/config-file/managed-guard', () => ({
  assertNotManaged: async () => undefined,
}))

vi.mock('@/lib/server/domains/settings/settings.helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/server/domains/settings/settings.helpers')>()),
  invalidateSettingsCache: async () => undefined,
}))

vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 100 })),
  getClientIp: vi.fn(() => '127.0.0.1'),
}))

const { createApiKey } = await import('@/lib/server/domains/api-keys/api-key.service')
const { withApiKeyAuth } = await import('@/lib/server/domains/api/auth')
const { setPrincipalRole } = await import('@/lib/server/domains/principals/principal.factory')
const { runWithAuditAttribution, UI_ATTRIBUTION } = await import('../attribution')
const { recordApiWrite } = await import('../api-write')
const { actorFromAuth, queryAuditEvents, recordAuditEvent, recordAuditEventInTransaction } =
  await import('../log')
const { settingsCallerFromApiAuth } = await import('@/lib/server/domains/settings-registry/http')
const { changeSettingsArea, readSettingsArea } =
  await import('@/lib/server/domains/settings-registry')

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: apiKeys.id, kind: apiKeys.kind }).from(apiKeys).limit(0)
    await db.select({ id: roles.id }).from(roles).where(eq(roles.key, SYSTEM_ROLES.ADMIN))
  },
})

if (fixture.available) {
  beforeEach(() => fixture.begin())
  afterEach(async () => {
    vi.restoreAllMocks()
    await fixture.rollback()
  })
  afterAll(() => fixture.close())
}

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
const ADMIN_GRANTER = { permissions: ALL_PERMISSIONS, role: 'admin' as const }

async function seedTeammate(role: 'admin' | 'member') {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  const email = `actor-role-${suffix()}@example.com`
  await testDb.insert(user).values({ id: userId, name: `Teammate ${role}`, email })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role, type: 'user', createdAt: new Date() })
  return { userId, principalId, email }
}

async function systemRoleId(key: string): Promise<RoleId> {
  const [row] = await testDb.select({ id: roles.id }).from(roles).where(eq(roles.key, key))
  return row.id as RoleId
}

async function seedCustomRole(name: string, granted: PermissionKey[]): Promise<RoleId> {
  const roleId = createId('role') as RoleId
  await testDb.insert(roles).values({ id: roleId, key: roleId, name, isSystem: false })
  for (const key of granted) {
    const [row] = await testDb
      .select({ id: permissions.id })
      .from(permissions)
      .where(eq(permissions.key, key))
      .limit(1)
    await testDb.insert(rolePermissions).values({ roleId, permissionId: row.id })
  }
  return roleId
}

async function workspaceKey(name: string, roleKey: string) {
  const creator = await seedTeammate('admin')
  return createApiKey(
    { name, kind: 'workspace', scopes: API_KEY_SCOPES, roleId: await systemRoleId(roleKey) },
    creator.principalId,
    ADMIN_GRANTER
  )
}

/** One REST write made with the key, recorded by the API boundary. */
async function writeWithKey(token: string, headers: Record<string, string> = {}) {
  const request = new Request('https://example.com/api/v1/posts', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, ...headers },
  })
  await runWithAuditAttribution(null, async () => {
    await withApiKeyAuth(request)
    await recordApiWrite(request, new Response(null, { status: 204 }))
  })
}

async function rowFor(where: { credentialId?: string; actorEmail?: string }) {
  const rows = await queryAuditEvents({ limit: 50, actorEmail: where.actorEmail })
  return rows.find((r) =>
    where.credentialId ? r.credentialId === where.credentialId : r.actorEmail === where.actorEmail
  )
}

describe.skipIf(!fixture.available)('the role an audit row names for its actor', () => {
  it('names a workspace key holding the Admin role as Admin, not by its tier', async () => {
    const creator = await seedTeammate('admin')
    const { apiKey, plainTextKey } = await createApiKey(
      {
        name: 'Admin key',
        kind: 'workspace',
        scopes: API_KEY_SCOPES,
        roleId: await systemRoleId(SYSTEM_ROLES.ADMIN),
      },
      creator.principalId,
      ADMIN_GRANTER
    )

    await writeWithKey(plainTextKey)

    const row = await rowFor({ credentialId: apiKey.id })
    expect(row).toMatchObject({
      eventType: 'api.write',
      actorRole: 'member',
      actorRoleName: 'Admin',
    })
  })

  it('names a workspace key holding a custom role by that role', async () => {
    const creator = await seedTeammate('admin')
    const roleId = await seedCustomRole('Billing bot', [PERMISSIONS.POST_CREATE])
    const { apiKey, plainTextKey } = await createApiKey(
      { name: 'Custom key', kind: 'workspace', scopes: API_KEY_SCOPES, roleId },
      creator.principalId,
      ADMIN_GRANTER
    )

    await writeWithKey(plainTextKey)

    const row = await rowFor({ credentialId: apiKey.id })
    expect(row?.actorRoleName).toBe('Billing bot')
  })

  it("keeps only the tier for a personal key, which acts within its creator's access", async () => {
    const creator = await seedTeammate('admin')
    const { apiKey, plainTextKey } = await createApiKey(
      { name: 'Personal key', scopes: API_KEY_SCOPES },
      creator.principalId
    )

    await writeWithKey(plainTextKey)

    const row = await rowFor({ credentialId: apiKey.id })
    expect(row).toMatchObject({ eventType: 'api.write', actorRoleName: null })
  })

  it('names a teammate holding the Admin role as Admin', async () => {
    const person = await seedTeammate('member')
    await setPrincipalRole({ principalId: person.principalId }, 'member', {
      assignRoleId: await systemRoleId(SYSTEM_ROLES.ADMIN),
    })
    const auth = {
      user: { id: person.userId, email: person.email },
      principal: { id: person.principalId, role: 'member', type: 'user' },
    } as unknown as AuthContext

    await runWithAuditAttribution(UI_ATTRIBUTION, () =>
      recordAuditEvent({ event: 'webhook.created', actor: actorFromAuth(auth) })
    )

    const row = await rowFor({ actorEmail: person.email })
    expect(row).toMatchObject({ actorRole: 'member', actorRoleName: 'Admin' })
  })

  it('finds the role of an actor named only by their user, as sign-in events are', async () => {
    const person = await seedTeammate('member')
    await setPrincipalRole({ principalId: person.principalId }, 'member', {
      assignRoleId: await seedCustomRole('Night shift', [PERMISSIONS.POST_CREATE]),
    })

    await recordAuditEvent({
      event: 'auth.signin.success',
      actor: { userId: person.userId, email: person.email, role: 'member', type: 'user' },
    })

    const row = await rowFor({ actorEmail: person.email })
    expect(row).toMatchObject({ actorRole: 'member', actorRoleName: 'Night shift' })
  })

  it('keeps the tier for a teammate with no assigned role, as the team list shows them', async () => {
    const person = await seedTeammate('admin')

    await recordAuditEvent({
      event: 'auth.signin.success',
      actor: { userId: person.userId, email: person.email, role: 'admin', type: 'user' },
    })

    const row = await rowFor({ actorEmail: person.email })
    expect(row).toMatchObject({ actorRole: 'admin', actorRoleName: null })
  })

  it('leaves a row written before role names were recorded with only its tier', async () => {
    const email = `old-row-${suffix()}@example.com`
    await testDb.insert(auditLog).values({
      eventType: 'api.write',
      eventOutcome: 'success',
      actorEmail: email,
      actorRole: 'member',
      authMethod: 'api_key',
      metadata: { method: 'POST', route: '/api/v1/posts', status: 201 },
    })

    const row = await rowFor({ actorEmail: email })
    expect(row).toMatchObject({ actorRole: 'member', actorRoleName: null })
  })

  it('names a workspace key on the Owner or Manager preset, which rides its tier unassigned', async () => {
    const owner = await workspaceKey('Owner key', SYSTEM_ROLES.OWNER)
    const manager = await workspaceKey('Manager key', SYSTEM_ROLES.MANAGER)
    // A preset key holds no assignment of its own; drop the seeded rows so the
    // name can only come from the preset.
    for (const key of [owner, manager]) {
      await testDb
        .delete(principalRoleAssignments)
        .where(eq(principalRoleAssignments.principalId, key.apiKey.principalId))
    }

    await writeWithKey(owner.plainTextKey)
    await writeWithKey(manager.plainTextKey)

    expect(await rowFor({ credentialId: owner.apiKey.id })).toMatchObject({
      actorRole: 'admin',
      actorRoleName: 'Owner',
    })
    expect(await rowFor({ credentialId: manager.apiKey.id })).toMatchObject({
      actorRole: 'member',
      actorRoleName: 'Manager',
    })
  })

  it("names the key's role on the one summary row an import keeps per minute", async () => {
    const { apiKey, plainTextKey } = await workspaceKey('Import key', SYSTEM_ROLES.OWNER)
    // Both writes land in the same minute's summary row.
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-01-01T12:00:30Z'))

    await writeWithKey(plainTextKey, { 'x-import-mode': 'true' })
    await writeWithKey(plainTextKey, { 'x-import-mode': 'true' })

    const rows = (await queryAuditEvents({ limit: 50 })).filter((r) => r.credentialId === apiKey.id)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ eventType: 'api.import', actorRoleName: 'Owner' })
    expect(rows[0].metadata).toMatchObject({ count: 2 })
  })

  it('names the key on the rows a settings change made with a workspace key writes', async () => {
    const { apiKey, plainTextKey } = await workspaceKey('Settings key', SYSTEM_ROLES.ADMIN)
    await testDb.delete(settings)
    await testDb.insert(settings).values({
      name: 'Acme',
      slug: `acme-${suffix()}`,
      createdAt: new Date(),
      brandingConfig: '{}',
      widgetConfig: '{}',
      metadata: '{}',
      featureFlags: '{}',
      portalConfig: '{}',
    })
    const request = new Request('https://example.com/api/v1/settings/changelog', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${plainTextKey}` },
    })

    await runWithAuditAttribution(null, async () => {
      const caller = settingsCallerFromApiAuth(await withApiKeyAuth(request))
      const { revision } = await readSettingsArea(caller.actor, 'changelog')
      const result = await changeSettingsArea(caller, 'changelog', {
        patch: { emailsDisabled: true },
        expectedRevision: revision,
      })
      expect(result.status).toBe('applied')
    })

    const rows = (await queryAuditEvents({ limit: 50 })).filter((r) => r.credentialId === apiKey.id)
    const applied = rows.find((r) => r.eventType === 'settings.applied')
    const emailSwitch = rows.find((r) => r.eventType === 'email.switch.changed')
    expect(applied).toMatchObject({ actorRole: 'member', actorRoleName: 'Admin' })
    expect(emailSwitch).toMatchObject({ actorRole: 'member', actorRoleName: 'Admin' })
  })

  it("does not let a caller's metadata pass off a role name of its own", async () => {
    const person = await seedTeammate('admin')

    await recordAuditEvent({
      event: 'auth.signin.success',
      actor: { userId: person.userId, email: person.email, role: 'admin', type: 'user' },
      metadata: { actorRoleName: 'Owner', source: 'test' },
    })

    const row = await rowFor({ actorEmail: person.email })
    expect(row).toMatchObject({ actorRoleName: null, metadata: { source: 'test' } })
    expect(row?.metadata).not.toHaveProperty('actorRoleName')
  })

  it("keeps the caller's transaction and writes the row when the role read fails inside it", async () => {
    const person = await seedTeammate('member')
    const outerEmail = `outer-write-${suffix()}@example.com`

    const auditId = await testDb.transaction(async (tx) => {
      await tx.insert(user).values({
        id: createId('user') as UserId,
        name: 'Outer write',
        email: outerEmail,
      })
      // A temporary table shadows roles for this connection only, so the
      // lookup fails with a real Postgres error on this transaction, as a
      // timeout or a cancel would, without locking the shared table.
      await tx.execute(sql`create temporary table roles (id int)`)
      const id = await recordAuditEventInTransaction(tx, {
        event: 'webhook.created',
        actor: { userId: person.userId, email: person.email, role: 'member', type: 'user' },
      })
      await tx.execute(sql`drop table pg_temp.roles`)
      return id
    })

    const [outer] = await testDb
      .select({ id: user.id })
      .from(user)
      .where(eq(user.email, outerEmail))
    expect(outer).toBeDefined()
    const row = await rowFor({ actorEmail: person.email })
    expect(row).toMatchObject({ id: auditId, eventType: 'webhook.created', actorRoleName: null })
  })
})
