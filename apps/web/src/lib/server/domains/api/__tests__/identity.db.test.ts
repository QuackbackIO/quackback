/**
 * Real-Postgres coverage for the /api/v1/me routes: the route handler, key
 * verification and authority resolution all run against the live schema inside
 * a rolled-back transaction, so the endpoint uses the key’s actual authority.
 */
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest'
import { z } from 'zod'
import { createId, type PrincipalId, type RoleId, type UserId } from '@quackback/ids'
import { createDbTestFixture, testDb } from '@/lib/server/__tests__/db-test-fixture'
import { runWithAuditAttribution } from '@/lib/server/audit/attribution'
import { handleRequestWithAuditAttribution } from '@/lib/server/audit/request-boundary'
import {
  APP_VERSION,
  apiKeys,
  auditLog,
  eq,
  permissions,
  principal,
  rolePermissions,
  roles,
  settings,
  user,
} from '@/lib/server/db'
import {
  ALL_PERMISSIONS,
  PERMISSIONS,
  SYSTEM_ROLES,
  type PermissionKey,
} from '@/lib/shared/permissions'

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}))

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

vi.mock('@/lib/server/domains/api/rate-limit', () => ({
  checkRateLimit: vi.fn(async () => ({ allowed: true, remaining: 100 })),
  getClientIp: vi.fn(() => '127.0.0.1'),
}))

import { Route as IdentityRoute } from '@/routes/api/v1/me'
import { Route as KeyRoute } from '@/routes/api/v1/me.key'
import { Route as ManagedKeyRoute } from '@/routes/api/v1/keys/$keyId'
import { Route as PermissionsRoute } from '@/routes/api/v1/me.permissions'
import { generateOpenAPISpec } from '../openapi'
import '../schemas/workspace'
import { createApiKey } from '@/lib/server/domains/api-keys/api-key.service'
import {
  removeTeamMember,
  updateMemberRole,
} from '@/lib/server/domains/principals/principal.service'

const fixture = await createDbTestFixture({
  probe: async (db) => {
    await db.select({ id: apiKeys.id, creator: apiKeys.createdById }).from(apiKeys).limit(0)
    await db.select({ id: principal.id, blocked: principal.blockedAt }).from(principal).limit(0)
  },
})

const suffix = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

async function seedTeammate(role: 'admin' | 'member'): Promise<PrincipalId> {
  const userId = createId('user') as UserId
  const principalId = createId('principal') as PrincipalId
  await testDb
    .insert(user)
    .values({ id: userId, name: `Teammate ${role}`, email: `me-perms-${suffix()}@example.com` })
  await testDb
    .insert(principal)
    .values({ id: principalId, userId, role, type: 'user', createdAt: new Date() })
  return principalId
}

/** A custom role holding exactly `granted`. */
async function seedCustomRole(granted: PermissionKey[]): Promise<RoleId> {
  const roleId = createId('role') as RoleId
  await testDb.insert(roles).values({ id: roleId, key: roleId, name: 'Narrow', isSystem: false })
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

interface PermissionRow {
  permission: PermissionKey
  scope: string
  permissionHeld: boolean
  scopeHeld: boolean
  allowed: boolean
}

async function get(token: string, permissions = false) {
  const route = permissions ? PermissionsRoute : IdentityRoute
  const url = 'https://feedback.example.org/api/v1/me' + (permissions ? '/permissions' : '')
  const request = new Request(url, {
    headers: { Authorization: `Bearer ${token}` },
  })
  type Handler = (ctx: { request: Request }) => Promise<Response>
  const { GET } = (route.options as unknown as { server: { handlers: { GET: Handler } } }).server
    .handlers
  return GET({ request })
}

async function held(token: string) {
  const response = await get(token, true)
  expect(response.status).toBe(200)
  const rows = (await response.json()).data as PermissionRow[]
  return {
    rows,
    held: rows.filter((r) => r.permissionHeld).map((r) => r.permission),
    allowed: rows.filter((r) => r.allowed).map((r) => r.permission),
  }
}

if (fixture.available) {
  beforeEach(() => fixture.begin())
  afterEach(() => fixture.rollback())
  afterAll(() => fixture.close())
}

describe.skipIf(!fixture.available)('GET /api/v1/me (real Postgres)', () => {
  it.each(['personal', 'workspace'] as const)(
    'publishes API versions for a %s key',
    async (kind) => {
      const id = createId('workspace')
      await testDb.insert(settings).values({ id, name: 'Example', slug: id, createdAt: new Date() })
      const creator = await seedTeammate('admin')
      const [manager] = await testDb
        .select({ id: roles.id })
        .from(roles)
        .where(eq(roles.key, SYSTEM_ROLES.MANAGER))
      const { plainTextKey } = await createApiKey(
        {
          kind,
          name: 'Read only',
          scopes: ['read:feedback'],
          roleId: kind === 'workspace' ? (manager.id as RoleId) : undefined,
        },
        creator,
        { role: 'admin', permissions: ALL_PERMISSIONS }
      )
      const response = await get(plainTextKey)
      expect(response.status).toBe(200)
      const body = await response.json()
      expect(body.data.keyKind).toBe(kind)
      expect(body.data.deployment.protocol).toBe(1)
      expect(body.data.api).toEqual({
        revision: 1,
        appVersion: APP_VERSION,
        minCliVersion: '0.1.0-0',
      })

      const published = generateOpenAPISpec().paths?.['/me']?.get?.responses?.['200']
      if (!published || !('content' in published)) throw new Error('Missing identity response')
      const schema = published.content?.['application/json']?.schema
      expect(schema).toHaveProperty('properties.data.properties.api')
      expect(z.fromJSONSchema(schema as z.core.JSONSchema.JSONSchema).parse(body)).toEqual(body)
    }
  )
})

describe.skipIf(!fixture.available)('GET /api/v1/me/permissions (real Postgres)', () => {
  it('follows the creator’s custom role, its narrowing and their removal from the team', async () => {
    const creator = await seedTeammate('member')
    const manager = await seedTeammate('admin')
    const granter = { granterPermissions: ALL_PERMISSIONS, granterRole: 'admin' as const }
    const setRole = async (granted: PermissionKey[]) =>
      updateMemberRole(creator, 'member', manager, null, undefined, {
        ...granter,
        assignRoleId: await seedCustomRole(granted),
      })
    await setRole([PERMISSIONS.POST_VIEW_PRIVATE, PERMISSIONS.POST_CREATE])
    const { plainTextKey } = await createApiKey(
      { name: 'Feedback triage', scopes: ['read:feedback', 'write:feedback'] },
      creator
    )

    const before = await held(plainTextKey)
    expect(before.held.sort()).toEqual([PERMISSIONS.POST_CREATE, PERMISSIONS.POST_VIEW_PRIVATE])
    expect(before.allowed.sort()).toEqual([PERMISSIONS.POST_CREATE, PERMISSIONS.POST_VIEW_PRIVATE])

    await setRole([PERMISSIONS.POST_VIEW_PRIVATE])
    const narrowed = await held(plainTextKey)
    expect(narrowed.held).toEqual([PERMISSIONS.POST_VIEW_PRIVATE])
    expect(narrowed.allowed).toEqual([PERMISSIONS.POST_VIEW_PRIVATE])

    await removeTeamMember(creator, manager, null, undefined, { granterRole: 'admin' })
    const removed = await get(plainTextKey, true)
    expect(removed.status).toBe(401)
    expect(await removed.json()).not.toHaveProperty('data')
  })

  it('shows a permission the key scope excludes as held but not allowed', async () => {
    const creator = await seedTeammate('admin')
    const { plainTextKey } = await createApiKey(
      { name: 'Read only', scopes: ['read:feedback'] },
      creator
    )

    const { rows } = await held(plainTextKey)
    expect(rows).toContainEqual(
      expect.objectContaining({
        permission: PERMISSIONS.POST_CREATE,
        scope: 'write:feedback',
        permissionHeld: true,
        scopeHeld: false,
        allowed: false,
      })
    )
    expect(rows).toContainEqual(
      expect.objectContaining({
        permission: PERMISSIONS.POST_VIEW_PRIVATE,
        permissionHeld: true,
        scopeHeld: true,
        allowed: true,
      })
    )
  })
})

async function revokeSelf(token: string, query = '') {
  const request = new Request('https://feedback.example.org/api/v1/me/key' + query, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` },
  })
  type Handler = (ctx: { request: Request }) => Promise<Response>
  const { DELETE } = (KeyRoute.options as unknown as { server: { handlers: { DELETE: Handler } } })
    .server.handlers
  const { response } = await handleRequestWithAuditAttribution({
    request,
    handlerType: 'router',
    next: async () => ({ response: await DELETE({ request }) }),
  })
  return response
}

describe.skipIf(!fixture.available)('DELETE /api/v1/me/key (real Postgres)', () => {
  it.each(['member', 'admin'] as const)(
    'revokes a legacy key without changing its %s creator or their other keys',
    async (role) => {
      const owner = await seedTeammate(role)
      const { apiKey, plainTextKey } = await createApiKey({ name: 'Legacy' }, owner)
      await testDb.update(apiKeys).set({ principalId: owner }).where(eq(apiKeys.id, apiKey.id))
      const sibling = await createApiKey({ name: 'Travel' }, owner)
      const before = await held(sibling.plainTextKey)
      expect(before.held.length).toBeGreaterThan(0)

      expect((await revokeSelf(plainTextKey)).status).toBe(200)
      const [key] = await testDb.select().from(apiKeys).where(eq(apiKeys.id, apiKey.id))
      expect(key.revokedAt).toBeInstanceOf(Date)
      const [person] = await testDb.select().from(principal).where(eq(principal.id, owner))
      expect(person.role).toBe(role)
      expect(await held(sibling.plainTextKey)).toEqual(before)
      const events = await testDb.select().from(auditLog).where(eq(auditLog.targetId, apiKey.id))
      expect(events).toMatchObject([
        {
          eventType: 'api_key.revoked',
          actorUserId: person.userId,
          actorRole: role,
          credentialId: apiKey.id,
          onBehalfOfPrincipalId: owner,
        },
      ])
    }
  )

  it('does not demote a different key’s service principal when revoking by ID', async () => {
    const owner = await seedTeammate('admin')
    const caller = await createApiKey({ name: 'Manager', scopes: ['write:access'] }, owner)
    const { apiKey } = await createApiKey({ name: 'Old' }, owner)
    await testDb
      .update(apiKeys)
      .set({ principalId: caller.apiKey.principalId })
      .where(eq(apiKeys.id, apiKey.id))
    const request = new Request('https://feedback.example.org/api/v1/keys/' + apiKey.id, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${caller.plainTextKey}` },
    })
    type Handler = (ctx: { request: Request; params: { keyId: string } }) => Promise<Response>
    const { DELETE } = (
      ManagedKeyRoute.options as unknown as { server: { handlers: { DELETE: Handler } } }
    ).server.handlers
    const response = await runWithAuditAttribution(null, () =>
      DELETE({ request, params: { keyId: apiKey.id } })
    )
    expect(response.status).toBe(200)
    expect((await get(caller.plainTextKey, true)).status).toBe(200)
  })

  it('revokes only the calling personal key and records the acting key and teammate', async () => {
    const owner = await seedTeammate('member')
    const { apiKey, plainTextKey } = await createApiKey(
      { name: 'Desk', scopes: ['read:chat'] },
      owner
    )
    const sibling = await createApiKey({ name: 'Travel' }, owner)
    const other = await createApiKey({ name: 'Reader' }, await seedTeammate('member'))
    expect((await get(plainTextKey, true)).status).toBe(200)
    const response = await revokeSelf(plainTextKey, '?keyId=' + other.apiKey.id)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: { id: apiKey.id, revoked: true } })
    expect((await get(plainTextKey, true)).status).toBe(401)
    expect((await revokeSelf(plainTextKey)).status).toBe(401)
    expect((await get(sibling.plainTextKey, true)).status).toBe(200)
    expect((await get(other.plainTextKey, true)).status).toBe(200)
    const events = await testDb.select().from(auditLog).where(eq(auditLog.targetId, apiKey.id))
    expect(events).toMatchObject([
      {
        eventType: 'api_key.revoked',
        authMethod: 'api_key',
        credentialId: apiKey.id,
        onBehalfOfPrincipalId: owner,
        clientName: 'Desk',
        targetType: 'api_key',
        targetId: apiKey.id,
        beforeValue: { name: 'Desk', kind: 'personal' },
      },
    ])
  })

  it('allows a workspace key with no permissions or scopes to revoke itself and demotes its principal', async () => {
    const { apiKey, plainTextKey } = await createApiKey(
      { name: 'Sync', kind: 'workspace', roleId: await seedCustomRole([]), scopes: ['read:chat'] },
      await seedTeammate('admin'),
      { role: 'admin', permissions: ALL_PERMISSIONS }
    )
    // An empty stored array is a legacy full grant. An unknown scope grants nothing.
    await testDb.update(apiKeys).set({ scopes: '["retired"]' }).where(eq(apiKeys.id, apiKey.id))
    expect((await get(plainTextKey, true)).status).toBe(403)
    expect((await revokeSelf(plainTextKey)).status).toBe(200)
    expect((await revokeSelf(plainTextKey)).status).toBe(401)
    const [actor] = await testDb
      .select()
      .from(principal)
      .where(eq(principal.id, apiKey.principalId))
    expect(actor.role).toBe('user')
    const [event] = await testDb.select().from(auditLog).where(eq(auditLog.targetId, apiKey.id))
    expect(event).toMatchObject({
      eventType: 'api_key.revoked',
      credentialId: apiKey.id,
      onBehalfOfPrincipalId: null,
      clientName: 'Sync',
      metadata: { actorRoleName: 'Narrow' },
    })
    const events = await testDb.select().from(auditLog).where(eq(auditLog.credentialId, apiKey.id))
    expect(events).toContainEqual(
      expect.objectContaining({
        eventType: 'api.write',
        metadata: expect.objectContaining({ route: '/api/v1/me/key', actorRoleName: 'Narrow' }),
      })
    )
  })

  it.each(['expired', 'suspended'])(
    'refuses a credential that is %s without revoking it',
    async (state) => {
      const owner = await seedTeammate('member')
      const { apiKey, plainTextKey } = await createApiKey({ name: 'Desk' }, owner)
      if (state === 'expired')
        await testDb
          .update(apiKeys)
          .set({ expiresAt: new Date(0) })
          .where(eq(apiKeys.id, apiKey.id))
      else
        await testDb.update(principal).set({ blockedAt: new Date() }).where(eq(principal.id, owner))
      expect((await revokeSelf(plainTextKey)).status).toBe(401)
      const [row] = await testDb.select().from(apiKeys).where(eq(apiKeys.id, apiKey.id))
      expect(row.revokedAt).toBeNull()
    }
  )
})
